// D8 inside the helper JVM. Application classes are dexed one file per class
// and only when they or something their desugaring reads has changed. The
// per-class files are then merged into classes.dex. Libraries are dexed once
// per set of jars and never merged with the application again.
import com.android.tools.r8.ByteDataView;
import com.android.tools.r8.CompilationFailedException;
import com.android.tools.r8.CompilationMode;
import com.android.tools.r8.D8;
import com.android.tools.r8.D8Command;
import com.android.tools.r8.DesugarGraphConsumer;
import com.android.tools.r8.Diagnostic;
import com.android.tools.r8.DiagnosticsHandler;
import com.android.tools.r8.GlobalSyntheticsConsumer;
import com.android.tools.r8.OutputMode;
import com.android.tools.r8.origin.Origin;
import com.android.tools.r8.origin.PathOrigin;
import com.android.tools.r8.references.ClassReference;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

public final class ForgeD8 implements ForgeHelper.Op {
    // Thrown when per-class dexing cannot represent the result. The builder
    // then dexes everything in one pass with the command-line tool.
    static final String WHOLE = "Needs a whole-program DEX pass";

    private static final class Notes implements DiagnosticsHandler {
        final StringBuilder errors = new StringBuilder();
        @Override public void error(Diagnostic d) { errors.append(d.getOrigin()).append(": ").append(d.getDiagnosticMessage()).append('\n'); }
        @Override public void warning(Diagnostic d) {}
        @Override public void info(Diagnostic d) {}
    }

    private static void run(D8Command.Builder builder, Notes notes) throws Exception {
        try {
            D8.run(builder.build());
        } catch (CompilationFailedException e) {
            String text = notes.errors.toString().trim();
            throw new IllegalStateException(text.isEmpty() ? String.valueOf(e.getCause() == null ? e : e.getCause()) : text);
        }
    }

    private static D8Command.Builder base(Notes notes, List<String> args) {
        D8Command.Builder builder = D8Command.builder(notes)
            .setMode(CompilationMode.DEBUG)
            .setMinApiLevel(Integer.parseInt(ForgeHelper.or(args, "min", "23")));
        for (String file : ForgeHelper.all(args, "boot")) builder.addLibraryFiles(Path.of(file));
        return builder;
    }

    private static void clear(Path dir) throws IOException {
        if (!Files.exists(dir)) return;
        try (var walk = Files.walk(dir)) {
            for (Path path : (Iterable<Path>) walk.sorted(java.util.Comparator.reverseOrder())::iterator) Files.delete(path);
        }
    }

    private static String digest(byte[] data) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(data));
    }

    // index: class path relative to its root, a tab, size, modification time
    // and content digest. graph: a class, a tab, a class its DEX depends on.
    private String app(List<String> args) throws Exception {
        Path state = Path.of(ForgeHelper.one(args, "state")).resolve("dex");
        Path out = Path.of(ForgeHelper.one(args, "out"));
        Path parts = state.resolve("classes");
        Path indexFile = state.resolve("index");
        Path graphFile = state.resolve("graph");
        List<Path> roots = new ArrayList<>();
        for (String dir : ForgeHelper.all(args, "classes")) roots.add(Path.of(dir));

        Map<String, String[]> old = new HashMap<>();
        Map<String, Set<String>> dependents = new HashMap<>();
        if (Files.isRegularFile(indexFile) && Files.isRegularFile(graphFile)) {
            for (String line : Files.readAllLines(indexFile)) {
                String[] f = line.split("\t");
                if (f.length == 4) old.put(f[0], f);
            }
            for (String line : Files.readAllLines(graphFile)) {
                String[] f = line.split("\t");
                if (f.length == 2) dependents.computeIfAbsent(f[1], k -> new HashSet<>()).add(f[0]);
            }
        } else {
            clear(state);
        }
        Files.createDirectories(parts);

        Map<String, Path> files = new TreeMap<>();
        Map<Path, String> names = new HashMap<>();
        for (Path root : roots) {
            if (!Files.isDirectory(root)) continue;
            try (var walk = Files.walk(root)) {
                for (Path file : (Iterable<Path>) walk::iterator) {
                    String name = root.relativize(file).toString();
                    if (!name.endsWith(".class") || !Files.isRegularFile(file)) continue;
                    if (files.putIfAbsent(name, file) != null) throw new IllegalStateException("Class compiled twice: " + name);
                    names.put(file, name);
                }
            }
        }
        Map<String, String[]> now = new HashMap<>();
        Set<String> dirty = new HashSet<>();
        for (Map.Entry<String, Path> entry : files.entrySet()) {
            var info = Files.readAttributes(entry.getValue(), java.nio.file.attribute.BasicFileAttributes.class);
            String size = Long.toString(info.size());
            String time = Long.toString(info.lastModifiedTime().to(java.util.concurrent.TimeUnit.NANOSECONDS));
            String[] before = old.get(entry.getKey());
            String hash;
            if (before != null && before[1].equals(size) && before[2].equals(time)) hash = before[3];
            else hash = digest(Files.readAllBytes(entry.getValue()));
            now.put(entry.getKey(), new String[] {entry.getKey(), size, time, hash});
            if (before == null || !before[3].equals(hash)) dirty.add(entry.getKey());
        }
        Set<String> gone = new HashSet<>(old.keySet());
        gone.removeAll(now.keySet());

        // Whatever was desugared against a changed or removed class is dexed again.
        ArrayDeque<String> queue = new ArrayDeque<>(dirty);
        queue.addAll(gone);
        while (!queue.isEmpty()) {
            for (String user : dependents.getOrDefault(queue.poll(), Set.of())) {
                if (now.containsKey(user) && dirty.add(user)) queue.add(user);
            }
        }
        Path merged = state.resolve("classes.dex");
        boolean changed = !dirty.isEmpty() || !gone.isEmpty() || !Files.isRegularFile(merged);
        if (changed) {
            Files.deleteIfExists(indexFile);
            for (String name : gone) Files.deleteIfExists(parts.resolve(name.substring(0, name.length() - 6) + ".dex"));
            for (String name : dirty) Files.deleteIfExists(parts.resolve(name.substring(0, name.length() - 6) + ".dex"));
        }
        if (!dirty.isEmpty()) {
            Notes notes = new Notes();
            List<String[]> edges = new ArrayList<>();
            boolean[] global = {false};
            D8Command.Builder builder = base(notes, args).setIntermediate(true).setOutput(parts, OutputMode.DexFilePerClassFile);
            for (Path root : roots) if (Files.isDirectory(root)) builder.addClasspathFiles(root);
            for (String jar : ForgeHelper.all(args, "cp")) builder.addClasspathFiles(Path.of(jar));
            for (String name : dirty) builder.addProgramFiles(files.get(name));
            builder.setDesugarGraphConsumer(new DesugarGraphConsumer() {
                @Override public void accept(Origin dependent, Origin dependency) {
                    String a = name(dependent), b = name(dependency);
                    if (a != null && b != null && !a.equals(b)) synchronized (edges) { edges.add(new String[] {a, b}); }
                }
                private String name(Origin origin) {
                    return origin instanceof PathOrigin ? names.get(((PathOrigin) origin).getPath()) : null;
                }
                @Override public void finished() {}
            });
            builder.setGlobalSyntheticsConsumer(new GlobalSyntheticsConsumer() {
                @Override public void accept(ByteDataView data, ClassReference context, DiagnosticsHandler handler) { global[0] = true; }
                @Override public void finished(DiagnosticsHandler handler) {}
            });
            run(builder, notes);
            if (global[0]) { clear(state); throw new IllegalStateException(WHOLE); }
            // Keep the edges of classes that were not dexed again.
            StringBuilder graph = new StringBuilder();
            for (Map.Entry<String, Set<String>> entry : dependents.entrySet()) {
                for (String user : entry.getValue()) {
                    if (!dirty.contains(user) && now.containsKey(user)) graph.append(user).append('\t').append(entry.getKey()).append('\n');
                }
            }
            for (String[] edge : edges) graph.append(edge[0]).append('\t').append(edge[1]).append('\n');
            Files.writeString(graphFile, graph);
        } else if (!Files.isRegularFile(graphFile)) {
            Files.writeString(graphFile, "");
        }
        if (changed) {
            Path stage = state.resolve("merge");
            clear(stage);
            Files.createDirectories(stage);
            Notes notes = new Notes();
            D8Command.Builder builder = base(notes, args).setOutput(stage, OutputMode.DexIndexed);
            try (var walk = Files.walk(parts)) {
                for (Path file : (Iterable<Path>) walk.sorted()::iterator) {
                    if (file.toString().endsWith(".dex") && Files.isRegularFile(file)) builder.addProgramFiles(file);
                }
            }
            run(builder, notes);
            // Libraries take classes2.dex and up, so the application must fit in one file.
            if (Files.exists(stage.resolve("classes2.dex")) || !Files.isRegularFile(stage.resolve("classes.dex"))) {
                clear(state);
                throw new IllegalStateException(WHOLE);
            }
            Files.move(stage.resolve("classes.dex"), merged, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            StringBuilder index = new StringBuilder();
            for (String[] f : now.values()) index.append(String.join("\t", f)).append('\n');
            Files.writeString(indexFile, index);
        }
        Files.copy(merged, out.resolve("classes.dex"), StandardCopyOption.REPLACE_EXISTING);
        return dirty.size() + " of " + now.size();
    }

    // All libraries in one pass. Output: classes2.dex and up in `out`.
    private String libraries(List<String> args) throws Exception {
        Path out = Path.of(ForgeHelper.one(args, "out"));
        Path stage = out.resolveSibling(out.getFileName() + "." + ProcessHandle.current().pid() + ".part");
        clear(stage);
        Files.createDirectories(stage);
        Notes notes = new Notes();
        D8Command.Builder builder = base(notes, args).setOutput(stage, OutputMode.DexIndexed);
        for (String jar : ForgeHelper.all(args, "lib")) builder.addProgramFiles(Path.of(jar));
        run(builder, notes);
        int count = 0;
        while (Files.exists(stage.resolve(count == 0 ? "classes.dex" : "classes" + (count + 1) + ".dex"))) count++;
        for (int i = count; i >= 1; i--) {
            Files.move(stage.resolve(i == 1 ? "classes.dex" : "classes" + i + ".dex"), stage.resolve("classes" + (i + 1) + ".dex"));
        }
        Files.writeString(stage.resolve("count"), Integer.toString(count), StandardCharsets.UTF_8);
        clear(out);
        Files.move(stage, out, StandardCopyOption.ATOMIC_MOVE);
        return Integer.toString(count);
    }

    @Override
    public String run(List<String> args) throws Exception {
        return args.get(0).equals("libraries") ? libraries(args) : app(args);
    }
}
