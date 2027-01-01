// On-demand JVM for the direct Android build. One request per connection on a
// private Unix socket. The process exits when idle, when its socket is
// replaced or removed, or when a request names a different tool identity.
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.StandardProtocolFamily;
import java.net.UnixDomainSocketAddress;
import java.nio.channels.Channels;
import java.nio.channels.SelectionKey;
import java.nio.channels.Selector;
import java.nio.channels.ServerSocketChannel;
import java.nio.channels.SocketChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.ArrayList;
import java.util.List;

public final class ForgeHelper {
    static final int MAX_REQUEST = 4 << 20;

    interface Op { String run(List<String> args) throws Exception; }

    // Operation name to the class that serves it. A new tool adds its class
    // file and one entry here. Classes load on first use.
    static final java.util.Map<String, String> TOOLS = java.util.Map.of(
        "sign", "ForgeSign", "verify", "ForgeSign", "warm", "ForgeSign",
        "merge", "ForgeMerge");

    private static Object fileKey(Path path) {
        try {
            return Files.readAttributes(path, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS).fileKey();
        } catch (IOException e) {
            return null;
        }
    }

    private static boolean serving(Path socket) {
        try (SocketChannel probe = SocketChannel.open(StandardProtocolFamily.UNIX)) {
            return probe.connect(UnixDomainSocketAddress.of(socket));
        } catch (IOException e) {
            return false;
        }
    }

    private static String handle(String identity, List<String> lines) throws Exception {
        if (lines.size() < 2) throw new IllegalArgumentException("Empty request");
        if (!lines.get(0).equals(identity)) return null;
        String op = lines.get(1);
        List<String> args = lines.subList(2, lines.size());
        if (op.equals("ping") || op.equals("quit")) return "";
        // Each operation lives in its own class so that a missing optional
        // library only disables the operation that needs it.
        String name = TOOLS.get(op);
        if (name == null) throw new IllegalArgumentException("Unknown operation " + op);
        Op target = (Op) Class.forName(name).getDeclaredConstructor().newInstance();
        List<String> all = new ArrayList<>();
        all.add(op);
        all.addAll(args);
        return target.run(all);
    }

    private static List<String> request(SocketChannel client) throws IOException {
        InputStream in = Channels.newInputStream(client);
        ByteArrayOutputStream data = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        while (true) {
            int n = in.read(buffer);
            if (n < 0) break;
            data.write(buffer, 0, n);
            if (data.size() > MAX_REQUEST) throw new IOException("Request too large");
        }
        List<String> lines = new ArrayList<>();
        for (String line : data.toString(StandardCharsets.UTF_8).split("\n", -1)) lines.add(line);
        if (!lines.isEmpty() && lines.get(lines.size() - 1).isEmpty()) lines.remove(lines.size() - 1);
        return lines;
    }

    public static void main(String[] argv) throws Exception {
        Path socket = Path.of(argv[0]);
        long idle = Long.parseLong(argv[1]);
        String identity = argv[2];
        if (serving(socket)) return;
        Files.deleteIfExists(socket);
        try (ServerSocketChannel server = ServerSocketChannel.open(StandardProtocolFamily.UNIX);
             Selector selector = Selector.open()) {
            // Bind under a private name. A concurrent starter cannot observe a
            // socket that is not listening yet, and rename picks one winner.
            Path staging = socket.resolveSibling(socket.getFileName() + "." + ProcessHandle.current().pid());
            Files.deleteIfExists(staging);
            server.bind(UnixDomainSocketAddress.of(staging));
            Files.setPosixFilePermissions(staging, PosixFilePermissions.fromString("rw-------"));
            Object own = fileKey(staging);
            Files.move(staging, socket, java.nio.file.StandardCopyOption.ATOMIC_MOVE);
            server.configureBlocking(false);
            server.register(selector, SelectionKey.OP_ACCEPT);
            long last = System.nanoTime();
            boolean rested = false;
            while (true) {
                selector.select(1000);
                selector.selectedKeys().clear();
                SocketChannel client = server.accept();
                if (client == null) {
                    long quiet = (System.nanoTime() - last) / 1_000_000;
                    if (quiet >= idle || own == null || !own.equals(fileKey(socket))) break;
                    // Return build garbage to the OS once per quiet period.
                    if (!rested && quiet >= 2000) { System.gc(); rested = true; }
                    continue;
                }
                boolean stale = false;
                try (client) {
                    client.configureBlocking(true);
                    String reply;
                    try {
                        List<String> lines = request(client);
                        String result = handle(identity, lines);
                        // A build that is about to run compilers asks the
                        // helper to leave, so the two never add up in memory.
                        stale = result == null || lines.get(1).equals("quit");
                        reply = result == null ? "stale\n" : "ok\n" + result;
                    } catch (Throwable e) {
                        Throwable cause = e instanceof java.lang.reflect.InvocationTargetException && e.getCause() != null ? e.getCause() : e;
                        String message = cause.getMessage();
                        reply = "error\n" + (message == null || message.isEmpty() ? cause.toString() : message);
                    }
                    OutputStream out = Channels.newOutputStream(client);
                    out.write(reply.getBytes(StandardCharsets.UTF_8));
                    out.flush();
                } catch (IOException e) {
                    // The builder went away. Keep serving the next one.
                }
                if (stale) break;
                last = System.nanoTime();
                rested = false;
            }
            if (own != null && own.equals(fileKey(socket))) Files.deleteIfExists(socket);
        }
        System.exit(0);
    }
}
