// Signs and verifies with the apksig library from the installed build tools.
// Defaults match the apksigner command line and produce the same bytes.
import com.android.apksig.ApkSigner;
import com.android.apksig.ApkVerifier;
import com.android.apksig.util.DataSinks;
import com.android.apksig.util.DataSources;
import com.android.apksig.util.ReadableDataSink;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import java.nio.file.Files;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.cert.Certificate;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.List;

public final class ForgeSign implements ForgeHelper.Op {
    // A PKCS #12 store costs tens of milliseconds to open. Reuse the signer
    // only while the store file is the same file with the same content stamp.
    private static String stamp = "";
    private static ApkSigner.SignerConfig signer;

    private static String value(List<String> args, String key) {
        for (String arg : args) if (arg.startsWith(key + "=")) return arg.substring(key.length() + 1);
        throw new IllegalArgumentException("Missing " + key);
    }

    private static synchronized ApkSigner.SignerConfig signer(File store, String alias, String pass) throws Exception {
        var info = Files.readAttributes(store.toPath(), java.nio.file.attribute.BasicFileAttributes.class);
        String now = store + "\n" + alias + "\n" + info.fileKey() + "\n" + info.size() + "\n" + info.lastModifiedTime().toMillis();
        if (signer != null && now.equals(stamp)) return signer;
        KeyStore keys = KeyStore.getInstance(store, pass.toCharArray());
        PrivateKey key = (PrivateKey) keys.getKey(alias, pass.toCharArray());
        Certificate[] chain = keys.getCertificateChain(alias);
        if (key == null || chain == null) throw new IllegalArgumentException("No key " + alias + " in " + store);
        List<X509Certificate> certs = new ArrayList<>();
        for (Certificate cert : chain) certs.add((X509Certificate) cert);
        signer = new ApkSigner.SignerConfig.Builder(alias, key, certs).build();
        stamp = now;
        return signer;
    }

    private static void verify(File apk) throws Exception {
        ApkVerifier.Result result = new ApkVerifier.Builder(apk).build().verify();
        if (result.isVerified()) return;
        StringBuilder text = new StringBuilder("DOES NOT VERIFY");
        for (ApkVerifier.IssueWithParams issue : result.getErrors()) text.append("\nERROR: ").append(issue);
        throw new SecurityException(text.toString());
    }

    @Override
    public String run(List<String> args) throws Exception {
        if (args.get(0).equals("verify")) {
            verify(new File(value(args, "apk")));
            return "";
        }
        ApkSigner.SignerConfig config = signer(new File(value(args, "ks")), value(args, "alias"), value(args, "pass"));
        if (args.get(0).equals("warm")) {
            warm(config);
            return "";
        }
        File out = new File(value(args, "out"));
        new ApkSigner.Builder(List.of(config))
            .setInputApk(new File(value(args, "in")))
            .setOutputApk(out)
            .setOtherSignersSignaturesPreserved(false)
            .build()
            .sign();
        verify(out);
        // The builder compares this with its own digest of the file it
        // publishes, so the verified bytes are the published bytes.
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = Files.newInputStream(out.toPath())) {
            byte[] buffer = new byte[1 << 16];
            for (int n = in.read(buffer); n >= 0; n = in.read(buffer)) digest.update(buffer, 0, n);
        }
        return "sha256=" + HexFormat.of().formatHex(digest.digest()) + "\n";
    }

    // Loads the signing classes and the key while the compilers run, so the
    // real request does not pay for class loading. Signs a throwaway archive
    // in memory and writes nothing.
    private static void warm(ApkSigner.SignerConfig config) throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(bytes)) {
            zip.putNextEntry(new ZipEntry("classes.dex"));
            byte[] data = new byte[1 << 16];
            for (int i = 0; i < data.length; i++) data[i] = (byte) (i * 31 >> 3);
            zip.write(data);
            zip.closeEntry();
        }
        ReadableDataSink signed = DataSinks.newInMemoryDataSink();
        new ApkSigner.Builder(List.of(config))
            .setInputApk(DataSources.asDataSource(ByteBuffer.wrap(bytes.toByteArray())))
            .setOutputApk(signed)
            .setOtherSignersSignaturesPreserved(false)
            .setMinSdkVersion(23)
            .build()
            .sign();
        try {
            new ApkVerifier.Builder(signed).setMinCheckedPlatformVersion(23).build().verify();
        } catch (Exception e) {
            // The throwaway archive has no manifest. Loading the classes is enough.
        }
    }
}
