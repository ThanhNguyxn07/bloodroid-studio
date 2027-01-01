// Incremental Kotlin compilation through Kotlin's Build Tools API, inside the
// helper JVM. The compiler stays loaded between builds, so an edit pays for
// the files it touches and not for a compiler start.
import java.io.File;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jetbrains.kotlin.buildtools.api.CompilationResult;
import org.jetbrains.kotlin.buildtools.api.CompilationService;
import org.jetbrains.kotlin.buildtools.api.KotlinLogger;
import org.jetbrains.kotlin.buildtools.api.ProjectId;
import org.jetbrains.kotlin.buildtools.api.SharedApiClassesClassLoader;
import org.jetbrains.kotlin.buildtools.api.SourcesChanges;
import org.jetbrains.kotlin.buildtools.api.jvm.ClassSnapshotGranularity;
import org.jetbrains.kotlin.buildtools.api.jvm.ClasspathSnapshotBasedIncrementalCompilationApproachParameters;
import org.jetbrains.kotlin.buildtools.api.jvm.ClasspathSnapshotBasedIncrementalJvmCompilationConfiguration;
import org.jetbrains.kotlin.buildtools.api.jvm.JvmCompilationConfiguration;

public final class ForgeKotlin implements ForgeHelper.Op {
    // One compiler per set of compiler jars. A different Kotlin version gets
    // its own class loader.
    private static final Map<String, CompilationService> SERVICES = new HashMap<>();

    private static final class Log implements KotlinLogger {
        final StringBuilder errors = new StringBuilder();
        final StringBuilder warnings = new StringBuilder();
        @Override public boolean isDebugEnabled() { return false; }
        // "e: file:///dir/File.kt:3:5 text" becomes "/dir/File.kt:3:5: error: text",
        // the form the command-line compiler prints and the editor reads.
        private static String render(String message, String prefix, String kind) {
            if (!message.startsWith(prefix)) return message;
            String rest = message.substring(prefix.length());
            int space = rest.indexOf(' ');
            if (!rest.startsWith("file://") || space < 0) return kind + ": " + rest;
            String place = rest.substring(7, space);
            try { place = java.net.URLDecoder.decode(place.replace("+", "%2B"), StandardCharsets.UTF_8); } catch (IllegalArgumentException e) { /* keep the raw path */ }
            return place + ": " + kind + ":" + rest.substring(space);
        }
        @Override public void error(String message, Throwable cause) {
            errors.append(render(message, "e: ", "error")).append('\n');
            if (cause != null) errors.append(cause).append('\n');
        }
        @Override public void warn(String message, Throwable cause) {
            if (warnings.length() < 16384) warnings.append(render(message, "w: ", "warning")).append('\n');
        }
        @Override public void info(String message) {}
        @Override public void debug(String message) {}
        @Override public void lifecycle(String message) {}
    }

    private static CompilationService service(List<String> jars) throws Exception {
        String key = String.join(":", jars);
        CompilationService found = SERVICES.get(key);
        if (found != null) return found;
        URL[] urls = new URL[jars.size()];
        for (int i = 0; i < urls.length; i++) urls[i] = new File(jars.get(i)).toURI().toURL();
        // The implementation sees only the API classes of this loader, so its
        // own Kotlin runtime never mixes with the helper's.
        ClassLoader loader = new URLClassLoader(urls, SharedApiClassesClassLoader.newInstance());
        CompilationService service = CompilationService.loadImplementation(loader);
        SERVICES.put(key, service);
        return service;
    }

    static String hex(MessageDigest digest) { return HexFormat.of().formatHex(digest.digest()); }

    // A class path entry is snapshotted once per content stamp and shared by
    // every project that uses the same library.
    private static File snapshot(CompilationService service, Path dir, String entry) throws Exception {
        Path path = Path.of(entry);
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        digest.update(entry.getBytes(StandardCharsets.UTF_8));
        if (Files.isDirectory(path)) {
            // Directories are project output. Their content decides the name.
            try (var walk = Files.walk(path)) {
                for (Path file : (Iterable<Path>) walk.sorted()::iterator) {
                    if (!Files.isRegularFile(file)) continue;
                    BasicFileAttributes info = Files.readAttributes(file, BasicFileAttributes.class);
                    digest.update((file + "\0" + info.size() + "\0" + info.lastModifiedTime().toMillis() + "\n").getBytes(StandardCharsets.UTF_8));
                }
            }
        } else {
            BasicFileAttributes info = Files.readAttributes(path, BasicFileAttributes.class);
            digest.update(("\0" + info.size() + "\0" + info.lastModifiedTime().toMillis() + "\0" + info.fileKey()).getBytes(StandardCharsets.UTF_8));
        }
        Path target = dir.resolve(hex(digest) + ".snapshot");
        if (Files.isRegularFile(target)) return target.toFile();
        Files.createDirectories(dir);
        Path staged = dir.resolve(target.getFileName() + "." + ProcessHandle.current().pid() + ".part");
        ClassSnapshotGranularity detail = Files.isDirectory(path) ? ClassSnapshotGranularity.CLASS_MEMBER_LEVEL : ClassSnapshotGranularity.CLASS_LEVEL;
        service.calculateClasspathSnapshot(path.toFile(), detail).saveSnapshot(staged.toFile());
        Files.move(staged, target, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        return target.toFile();
    }

    private static CompilationResult compile(CompilationService service, JvmCompilationConfiguration config, ProjectId project,
                                             List<File> sources, List<String> options) throws Exception {
        // The compiler recurses deeply on long expressions. Helper threads are small.
        CompilationResult[] holder = new CompilationResult[1];
        Throwable[] failure = new Throwable[1];
        Thread thread = new Thread(null, () -> {
            try {
                holder[0] = service.compileJvm(project, service.makeCompilerExecutionStrategyConfiguration().useInProcessStrategy(), config, sources, options);
            } catch (Throwable e) {
                failure[0] = e;
            }
        }, "kotlin", 32L << 20);
        thread.start();
        thread.join();
        if (failure[0] != null) throw new RuntimeException(failure[0]);
        return holder[0];
    }

    private static void check(CompilationResult result, Log log, String tool) {
        if (result == CompilationResult.COMPILATION_SUCCESS) return;
        String text = log.errors.toString().trim();
        if (result == CompilationResult.COMPILATION_OOM_ERROR) throw new OutOfMemoryError(tool + " ran out of memory. Close other programs or raise BS_FORGE_HEAP_MB.");
        if (result == CompilationResult.COMPILER_INTERNAL_ERROR) throw new RuntimeException(tool + " compiler internal error\n" + text);
        throw new IllegalStateException(text.isEmpty() ? tool + " compiler failed: " + result : text);
    }

    // Stubs and annotation processing in one pass, without incremental state.
    private String kapt(List<String> args) throws Exception {
        CompilationService service = service(ForgeHelper.all(args, "impl"));
        Path out = Path.of(ForgeHelper.one(args, "out"));
        List<File> sources = new ArrayList<>();
        for (String file : ForgeHelper.all(args, "src")) sources.add(new File(file));
        List<String> options = new ArrayList<>(List.of("-no-jdk", "-no-stdlib", "-no-reflect",
            "-jvm-target", ForgeHelper.or(args, "target", "1.8"), "-module-name", ForgeHelper.or(args, "module", "app"),
            "-classpath", String.join(File.pathSeparator, ForgeHelper.all(args, "cp")), "-d", out.resolve("unused").toString()));
        List<String> roots = ForgeHelper.all(args, "jroot");
        if (!roots.isEmpty()) options.add("-Xjava-source-roots=" + String.join(",", roots));
        for (String plugin : ForgeHelper.all(args, "plugin")) options.add("-Xplugin=" + plugin);
        options.add("-Xplugin=" + ForgeHelper.one(args, "kapt"));
        String prefix = "plugin:org.jetbrains.kotlin.kapt3:";
        for (String name : new String[] {"sources", "classes", "stubs"}) {
            Files.createDirectories(out.resolve(name));
            options.add("-P"); options.add(prefix + name + "=" + out.resolve(name));
        }
        for (String jar : ForgeHelper.all(args, "kaptproc")) { options.add("-P"); options.add(prefix + "apclasspath=" + jar); }
        for (String option : ForgeHelper.all(args, "kaptopt")) { options.add("-P"); options.add(prefix + "apOption=" + option.replaceFirst("=", ":")); }
        options.add("-P"); options.add(prefix + "aptMode=stubsAndApt");
        options.add("-P"); options.add(prefix + "correctErrorTypes=true");
        options.addAll(ForgeHelper.all(args, "karg"));
        Log log = new Log();
        ProjectId project = new ProjectId.ProjectUUID(UUID.nameUUIDFromBytes(out.toString().getBytes(StandardCharsets.UTF_8)));
        check(compile(service, service.makeJvmCompilationConfiguration().useLogger(log), project, sources, options), log, "kapt");
        return log.warnings.toString();
    }

    @Override
    public String run(List<String> args) throws Exception {
        if (args.get(0).equals("kapt")) return kapt(args);
        List<String> impl = ForgeHelper.all(args, "impl");
        List<String> classpath = ForgeHelper.all(args, "cp");
        Path state = Path.of(ForgeHelper.one(args, "state"));
        Path out = Path.of(ForgeHelper.one(args, "out"));
        Path snapshots = Path.of(ForgeHelper.one(args, "snap"));
        File root = new File(ForgeHelper.one(args, "root"));
        CompilationService service = service(impl);

        List<File> sources = new ArrayList<>();
        for (String file : ForgeHelper.all(args, "src")) sources.add(new File(file));
        List<File> entries = new ArrayList<>();
        for (String entry : classpath) {
            if (new File(entry).exists()) entries.add(snapshot(service, snapshots, entry));
        }

        List<String> options = new ArrayList<>();
        options.add("-no-jdk"); options.add("-no-stdlib"); options.add("-no-reflect");
        options.add("-jvm-target"); options.add(ForgeHelper.or(args, "target", "1.8"));
        options.add("-module-name"); options.add(ForgeHelper.or(args, "module", "app"));
        options.add("-classpath"); options.add(String.join(File.pathSeparator, classpath));
        options.add("-d"); options.add(out.toString());
        // Kotlin reads Java declarations from source. javac runs afterwards.
        List<String> roots = ForgeHelper.all(args, "jroot");
        if (!roots.isEmpty()) options.add("-Xjava-source-roots=" + String.join(",", roots));
        for (String plugin : ForgeHelper.all(args, "plugin")) options.add("-Xplugin=" + plugin);
        options.addAll(ForgeHelper.all(args, "karg"));

        Log log = new Log();
        Path work = state.resolve("kotlin-ic");
        Files.createDirectories(work);
        Files.createDirectories(out);
        JvmCompilationConfiguration config = service.makeJvmCompilationConfiguration().useLogger(log);
        ClasspathSnapshotBasedIncrementalJvmCompilationConfiguration incremental = config.makeClasspathSnapshotBasedIncrementalCompilationConfiguration();
        incremental.setRootProjectDir(root).setBuildDir(state.toFile());
        incremental.usePreciseCompilationResultsBackup(true).keepIncrementalCompilationCachesInMemory(true);
        incremental.useOutputDirs(List.of(out.toFile(), work.toFile()));
        config.useIncrementalCompilation(work.toFile(), SourcesChanges.ToBeCalculated.INSTANCE,
            new ClasspathSnapshotBasedIncrementalCompilationApproachParameters(entries, state.resolve("kotlin-classpath.snapshot").toFile()),
            incremental);
        ProjectId project = new ProjectId.ProjectUUID(UUID.nameUUIDFromBytes(state.toString().getBytes(StandardCharsets.UTF_8)));
        check(compile(service, config, project, sources, options), log, "Kotlin");
        return log.warnings.toString();
    }
}
