// Runs Google's manifest merger the way the Android Gradle plugin does for an
// application: overlays, then libraries in priority order, then placeholders.
import com.android.manifmerger.ManifestMerger2;
import com.android.manifmerger.ManifestSystemProperty;
import com.android.manifmerger.MergingReport;
import com.android.utils.StdLogger;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.List;

public final class ForgeMerge implements ForgeHelper.Op {
    @Override
    public String run(List<String> args) throws Exception {
        String main = null;
        String out = null;
        for (String arg : args) {
            if (arg.startsWith("main=")) main = arg.substring(5);
            if (arg.startsWith("out=")) out = arg.substring(4);
        }
        if (main == null || out == null) throw new IllegalArgumentException("Missing main or out");
        StdLogger quiet = new StdLogger(StdLogger.Level.ERROR);
        ManifestMerger2.Invoker merger = ManifestMerger2.newMerger(new File(main), quiet, ManifestMerger2.MergeType.APPLICATION);
        merger.withFeatures(ManifestMerger2.Invoker.Feature.REMOVE_TOOLS_DECLARATIONS);
        for (String arg : args) {
            int cut = arg.indexOf('=');
            if (cut < 0) continue;
            String key = arg.substring(0, cut);
            String value = arg.substring(cut + 1);
            if (key.equals("overlay")) merger.addFlavorAndBuildTypeManifest(new File(value));
            else if (key.equals("library")) {
                // name<TAB>path. The name appears in merge diagnostics.
                int tab = value.indexOf('\t');
                if (tab < 0) merger.addLibraryManifest(new File(value));
                else merger.addLibraryManifest(value.substring(0, tab), new File(value.substring(tab + 1)));
            }
            else if (key.equals("namespace")) merger.setNamespace(value);
            else if (key.equals("feature")) merger.withFeatures(ManifestMerger2.Invoker.Feature.valueOf(value));
            else if (key.equals("property") || key.equals("placeholder")) {
                int split = value.indexOf('=');
                if (split < 0) throw new IllegalArgumentException("Expected name=value in " + key);
                String name = value.substring(0, split);
                String text = value.substring(split + 1);
                if (key.equals("placeholder")) merger.setPlaceHolderValue(name, text);
                else merger.setOverride(ManifestSystemProperty.valueOf(name), text);
            }
        }
        MergingReport report = merger.merge();
        StringBuilder notes = new StringBuilder();
        for (MergingReport.Record record : report.getLoggingRecords()) {
            if (record.getSeverity() == MergingReport.Record.Severity.INFO) continue;
            notes.append(record).append('\n');
        }
        if (report.getResult().isError()) throw new IllegalStateException("Manifest merger failed\n" + notes.toString().trim());
        String merged = report.getMergedDocument(MergingReport.MergedManifestKind.MERGED);
        if (merged == null) throw new IllegalStateException("Manifest merger produced no document\n" + notes);
        Path target = Path.of(out);
        Path staged = target.resolveSibling(target.getFileName() + ".part");
        Files.write(staged, merged.getBytes(StandardCharsets.UTF_8));
        Files.move(staged, target, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        return notes.toString();
    }
}
