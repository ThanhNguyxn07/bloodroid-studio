// Run once by Setup, never by a build. Compiles a small project twice, the
// second time after an edit, in a JVM that writes the classes it loaded to a
// class data archive as it exits. Build helpers map that archive.
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

public final class ForgeTrain {
    public static void main(String[] argv) throws Exception {
        List<String> lines = Files.readAllLines(Path.of(argv[0]));
        new ForgeCompile().run(lines);
        for (String line : lines) {
            if (!line.startsWith("kt=")) continue;
            Path file = Path.of(line.substring(3));
            Files.writeString(file, Files.readString(file) + "\nfun trained(): Int = 1\n");
            break;
        }
        new ForgeCompile().run(lines);
        System.exit(0);
    }
}
