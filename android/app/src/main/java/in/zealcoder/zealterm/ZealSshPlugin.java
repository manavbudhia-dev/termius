package in.zealcoder.zealterm;

import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.ActivityCallback;
import androidx.activity.result.ActivityResult;
import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.speech.RecognizerIntent;
import com.jcraft.jsch.ChannelDirectTCPIP;
import com.jcraft.jsch.ChannelExec;
import com.jcraft.jsch.ChannelSftp;
import com.jcraft.jsch.ChannelShell;
import com.jcraft.jsch.HostKey;
import com.jcraft.jsch.HostKeyRepository;
import com.jcraft.jsch.JSch;
import com.jcraft.jsch.JSchException;
import com.jcraft.jsch.Session;
import com.jcraft.jsch.SftpATTRS;
import com.jcraft.jsch.SftpException;
import com.jcraft.jsch.UIKeyboardInteractive;
import com.jcraft.jsch.UserInfo;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.CharBuffer;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Vector;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Native SSH for the Android app. Mirrors core/ssh-core.js so the shared UI works unchanged.
 * JS calls ZealSsh.call({method, args}); events arrive batched as {events:[...]}.
 */
@CapacitorPlugin(name = "ZealSsh")
public class ZealSshPlugin extends Plugin {

    // ---------- state ----------
    static class Conn {
        Session session;
        List<Session> chain = new ArrayList<>();
        ChannelSftp sftp;
    }
    static class Shell {
        ChannelShell ch;
        OutputStream out;
        String connId;
    }
    static class Forward {
        String connId;
        String type;
        String bindHost;
        int bindPort;
        String destHost;
        int destPort;
        ServerSocket socks;
    }

    private final Map<String, Conn> conns = new ConcurrentHashMap<>();
    private final Map<String, Shell> shells = new ConcurrentHashMap<>();
    private final Map<String, Forward> forwards = new ConcurrentHashMap<>();
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final ExecutorService writer = Executors.newSingleThreadExecutor();
    private final ScheduledExecutorService flusher = Executors.newSingleThreadScheduledExecutor();
    private final ConcurrentLinkedQueue<JSObject> events = new ConcurrentLinkedQueue<>();
    private final AtomicLong seq = new AtomicLong();

    static class CoreError extends Exception {
        final String code;
        final JSObject data;
        CoreError(String code, String msg) { this(code, msg, new JSObject()); }
        CoreError(String code, String msg, JSObject data) { super(msg); this.code = code; this.data = data; }
    }

    @Override
    public void load() {
        flusher.scheduleWithFixedDelay(this::flush, 16, 16, TimeUnit.MILLISECONDS);
    }

    private String nextId(String p) { return p + Long.toString(System.currentTimeMillis(), 36) + Long.toString(seq.incrementAndGet(), 36); }

    private void emit(JSObject ev) { events.add(ev); }

    private void flush() {
        if (events.isEmpty()) return;
        JSArray arr = new JSArray();
        JSObject ev;
        // merge consecutive data events for the same session
        JSObject last = null;
        while ((ev = events.poll()) != null) {
            if (last != null && "data".equals(ev.getString("type")) && "data".equals(last.getString("type"))
                    && ev.getString("sid") != null && ev.getString("sid").equals(last.getString("sid"))) {
                last.put("data", last.getString("data") + ev.getString("data"));
                continue;
            }
            if (last != null) arr.put(last);
            last = ev;
        }
        if (last != null) arr.put(last);
        JSObject wrap = new JSObject();
        wrap.put("events", arr);
        notifyListeners("event", wrap);
    }

    // ---------- JS entry ----------
    @PluginMethod
    public void call(PluginCall call) {
        final String method = call.getString("method", "");
        final JSONArray args = call.getArray("args", new JSArray());
        Runnable task = () -> {
            try {
                Object result = dispatch(method, args);
                JSObject ret = new JSObject();
                ret.put("result", result == null ? JSONObject.NULL : result);
                call.resolve(ret);
            } catch (CoreError e) {
                call.reject(e.getMessage(), e.code, e.data);
            } catch (Throwable e) {
                call.reject(e.getMessage() == null ? e.toString() : e.getMessage(), "ERROR", new JSObject());
            }
        };
        // keystrokes and resizes must stay in order
        if ("write".equals(method) || "resize".equals(method)) writer.execute(task); else pool.execute(task);
    }

    private static String str(JSONObject o, String k) {
        if (o == null || !o.has(k) || o.isNull(k)) return null;
        String s = o.optString(k, null);
        return (s == null || s.isEmpty()) ? null : s;
    }
    private static String sarg(JSONArray a, int i) { return (a.length() > i && !a.isNull(i)) ? a.optString(i) : null; }

    private Object dispatch(String m, JSONArray a) throws Exception {
        switch (m) {
            case "openConn": return openConn(a.getJSONObject(0));
            case "closeConn": closeConn(sarg(a, 0)); return true;
            case "shell": return shell(sarg(a, 0), a.optJSONObject(1));
            case "write": { Shell s = shells.get(sarg(a, 0)); if (s == null) return false; s.out.write(sarg(a, 1).getBytes(StandardCharsets.UTF_8)); s.out.flush(); return true; }
            case "resize": { Shell s = shells.get(sarg(a, 0)); if (s == null) return false; s.ch.setPtySize(a.getInt(1), a.getInt(2), 0, 0); return true; }
            case "closeShell": { Shell s = shells.get(sarg(a, 0)); if (s != null) s.ch.disconnect(); return true; }
            case "exec": return exec(sarg(a, 0), sarg(a, 1));
            // JSch's ChannelSftp is not thread-safe: every SFTP call on a connection runs under that connection's lock
            case "sftpRealpath": return withSftp(sarg(a, 0), s -> s.realpath(sarg(a, 1) == null ? "." : sarg(a, 1)));
            case "sftpList": return withSftp(sarg(a, 0), s -> sftpList(s, sarg(a, 1)));
            case "sftpStat": return withSftp(sarg(a, 0), s -> statObj(s.stat(sarg(a, 1))));
            case "sftpMkdir": return withSftp(sarg(a, 0), s -> { s.mkdir(sarg(a, 1)); return true; });
            case "sftpRmdir": return withSftp(sarg(a, 0), s -> { s.rmdir(sarg(a, 1)); return true; });
            case "sftpUnlink": return withSftp(sarg(a, 0), s -> { s.rm(sarg(a, 1)); return true; });
            case "sftpRename": return withSftp(sarg(a, 0), s -> { s.rename(sarg(a, 1), sarg(a, 2)); return true; });
            case "sftpChmod": { final int mode = a.getInt(2); return withSftp(sarg(a, 0), s -> { s.chmod(mode, sarg(a, 1)); return true; }); }
            case "sftpRemoveRecursive": return withSftp(sarg(a, 0), s -> { removeRecursive(s, sarg(a, 1)); return true; });
            case "sftpReadFile": return withSftp(sarg(a, 0), s -> sftpRead(s, sarg(a, 1), a.optJSONObject(2)));
            case "sftpWriteFile": return withSftp(sarg(a, 0), s -> sftpWrite(s, sarg(a, 1), sarg(a, 2), a.optJSONObject(3)));
            case "sftpDownloadToDevice": return withSftp(sarg(a, 0), s -> downloadToDevice(s, sarg(a, 1), sarg(a, 2)));
            case "saveTextToDevice": return saveToDevice(sarg(a, 0), new java.io.ByteArrayInputStream(sarg(a, 1).getBytes(StandardCharsets.UTF_8)), "text/plain");
            case "forwardStart": return forwardStart(sarg(a, 0), a.getJSONObject(1));
            case "forwardStop": forwardStop(sarg(a, 0)); return true;
            case "listForwards": return listForwards();
            case "http": return http(a.getJSONObject(0));
            case "resolveHost": return resolveHost(str(a.getJSONObject(0), "host"));
            case "probeTcp": { JSONObject o = a.getJSONObject(0); return probeTcp(str(o, "host"), o.optInt("port", 22), o.optInt("timeoutMs", 6000)); }
            case "platform": { JSObject o = new JSObject(); o.put("os", "android"); o.put("kind", "mobile"); o.put("features", new JSArray()); return o; }
            case "secureSet": { JSONObject o = a.getJSONObject(0); secureSet(str(o, "key"), str(o, "value")); return true; }
            case "secureGet": return secureGet(str(a.getJSONObject(0), "key"));
            case "openExternal": {
                String url = str(a.getJSONObject(0), "url");
                if (url != null && (url.startsWith("http://") || url.startsWith("https://"))) {
                    Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url)); i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); getContext().startActivity(i);
                }
                return true;
            }
            case "setWidgetSources": {
                JSONObject o = a.getJSONObject(0);
                JSONArray src = o.optJSONArray("sources");
                getContext().getSharedPreferences(StatusWidget.PREFS, Context.MODE_PRIVATE).edit().putString("sources", src == null ? "[]" : src.toString()).apply();
                StatusWidget.requestUpdate(getContext());
                return true;
            }
            case "pickFiles": return new JSArray();
            case "pickFolder": return null;
            default: throw new CoreError("NO_METHOD", "Not supported on Android: " + m);
        }
    }

    // ---------- voice input (Android speech recognizer) ----------
    @PluginMethod
    public void listen(PluginCall call) {
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, call.getString("lang", "en-IN"));
        i.putExtra(RecognizerIntent.EXTRA_PROMPT, call.getString("prompt", "Say what you want to do"));
        i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        try { startActivityForResult(call, i, "speechResult"); }
        catch (ActivityNotFoundException e) { call.reject("Voice input isn't available on this phone (install the Google app).", "NO_VOICE"); }
    }

    @ActivityCallback
    private void speechResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            java.util.ArrayList<String> m = result.getData().getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            JSObject r = new JSObject();
            r.put("text", m != null && !m.isEmpty() ? m.get(0) : "");
            call.resolve(r);
        } else call.reject("Cancelled", "CANCELLED");
    }

    interface SftpTask { Object run(ChannelSftp s) throws Exception; }
    private Object withSftp(String connId, SftpTask task) throws Exception {
        Conn c = conn(connId);
        synchronized (c) {
            if (c.sftp == null || !c.sftp.isConnected()) {
                ChannelSftp ch = (ChannelSftp) c.session.openChannel("sftp");
                ch.connect(15000);
                c.sftp = ch;
            }
            try { return task.run(c.sftp); }
            catch (SftpException e) { throw new CoreError("SFTP", e.getMessage()); }
        }
    }

    // ---------- connections ----------
    static String fingerprint(byte[] key) throws Exception {
        byte[] d = MessageDigest.getInstance("SHA-256").digest(key);
        return "SHA256:" + Base64.encodeToString(d, Base64.NO_WRAP | Base64.NO_PADDING);
    }
    static String keyType(byte[] key) {
        try { int len = ((key[0] & 255) << 24) | ((key[1] & 255) << 16) | ((key[2] & 255) << 8) | (key[3] & 255); return new String(key, 4, len, StandardCharsets.US_ASCII); }
        catch (Exception e) { return "unknown"; }
    }

    /** Accepts only fingerprints the UI already trusts; records what the server presented. */
    static class TrustRepo implements HostKeyRepository {
        final List<String> known = new ArrayList<>();
        String accept;
        String seenFp, seenType;
        public int check(String host, byte[] key) {
            try { seenFp = fingerprint(key); } catch (Exception e) { return NOT_INCLUDED; }
            seenType = keyType(key);
            if (accept != null && accept.equals(seenFp)) return OK;
            if (known.contains(seenFp)) return OK;
            return known.isEmpty() ? NOT_INCLUDED : CHANGED;
        }
        public void add(HostKey hostkey, UserInfo ui) {}
        public void remove(String host, String type) {}
        public void remove(String host, String type, byte[] key) {}
        public String getKnownHostsRepositoryID() { return "zealterm"; }
        public HostKey[] getHostKey() { return new HostKey[0]; }
        public HostKey[] getHostKey(String host, String type) { return new HostKey[0]; }
    }

    static class Prompts implements UserInfo, UIKeyboardInteractive {
        final String password;
        Prompts(String p) { password = p; }
        public String getPassphrase() { return null; }
        public String getPassword() { return password; }
        public boolean promptPassword(String message) { return password != null; }
        public boolean promptPassphrase(String message) { return false; }
        public boolean promptYesNo(String message) { return false; }
        public void showMessage(String message) {}
        public String[] promptKeyboardInteractive(String destination, String name, String instruction, String[] prompt, boolean[] echo) {
            if (password == null) return null;
            String[] r = new String[prompt.length];
            for (int i = 0; i < r.length; i++) r[i] = password;
            return r;
        }
    }

    private Session connectOne(JSONObject cfg, String overrideHost, int overridePort) throws Exception {
        JSch jsch = new JSch();
        TrustRepo repo = new TrustRepo();
        JSONArray kf = cfg.optJSONArray("knownFingerprints");
        if (kf != null) for (int i = 0; i < kf.length(); i++) repo.known.add(kf.optString(i));
        repo.accept = str(cfg, "acceptFingerprint");
        jsch.setHostKeyRepository(repo);
        String pk = str(cfg, "privateKey");
        if (pk != null) {
            String pass = str(cfg, "passphrase");
            try { jsch.addIdentity("key", pk.getBytes(StandardCharsets.UTF_8), null, pass == null ? null : pass.getBytes(StandardCharsets.UTF_8)); }
            catch (JSchException e) { throw new CoreError("BAD_KEY", "Could not load private key: " + e.getMessage()); }
        }
        String host = cfg.optString("host");
        int port = cfg.optInt("port", 22);
        String user = str(cfg, "username");
        Session s = jsch.getSession(user == null ? "" : user, overrideHost != null ? overrideHost : host, overrideHost != null ? overridePort : port);
        String password = str(cfg, "password");
        if (password != null) s.setPassword(password);
        s.setUserInfo(new Prompts(password));
        s.setConfig("StrictHostKeyChecking", "yes");
        s.setConfig("PreferredAuthentications", "publickey,keyboard-interactive,password");
        s.setServerAliveInterval(Math.max(5, cfg.optInt("keepalive", 15)) * 1000);
        s.setServerAliveCountMax(4);
        try {
            s.connect(20000);
        } catch (JSchException e) {
            String msg = e.getMessage() == null ? "" : e.getMessage();
            if (repo.seenFp != null && (msg.contains("HostKey") || msg.contains("reject"))) {
                JSObject d = new JSObject();
                d.put("fingerprint", repo.seenFp); d.put("keyType", repo.seenType); d.put("host", host); d.put("port", port);
                boolean changed = !repo.known.isEmpty();
                throw new CoreError(changed ? "HOSTKEY_MISMATCH" : "HOSTKEY_UNKNOWN", (changed ? "Host key for " : "Unknown host key for ") + host, d);
            }
            if (msg.contains("Auth fail") || msg.contains("Auth cancel")) throw new CoreError("AUTH_FAILED", "Authentication failed for " + user + "@" + host);
            if (msg.contains("timeout")) throw new CoreError("ETIMEDOUT", "Connection timed out");
            if (msg.contains("UnknownHost")) throw new CoreError("ENOTFOUND", "Host not found: " + host);
            if (msg.contains("Connection refused")) throw new CoreError("ECONNREFUSED", "Connection refused");
            throw new CoreError("CONNECT_FAILED", msg);
        }
        return s;
    }

    private JSObject openConn(JSONObject cfg) throws Exception {
        if ("telnet".equals(str(cfg, "protocol"))) throw new CoreError("UNSUPPORTED", "Telnet is available in the desktop app");
        Conn c = new Conn();
        JSONArray hops = cfg.optJSONArray("jump");
        String viaHost = null; int viaPort = 0;
        try {
            if (hops != null) {
                for (int i = 0; i < hops.length(); i++) {
                    JSONObject hop = hops.getJSONObject(i);
                    Session hs = connectOne(hop, viaHost, viaPort);
                    c.chain.add(hs);
                    JSONObject next = i + 1 < hops.length() ? hops.getJSONObject(i + 1) : cfg;
                    viaPort = hs.setPortForwardingL("127.0.0.1", 0, next.optString("host"), next.optInt("port", 22));
                    viaHost = "127.0.0.1";
                }
            }
            c.session = connectOne(cfg, viaHost, viaPort);
        } catch (Exception e) {
            for (Session s : c.chain) s.disconnect();
            throw e;
        }
        String id = nextId("c");
        conns.put(id, c);
        updateService();
        JSObject r = new JSObject();
        r.put("connId", id);
        return r;
    }

    private Conn conn(String id) throws CoreError {
        Conn c = conns.get(id);
        if (c == null || !c.session.isConnected()) throw new CoreError("NO_CONN", "Connection is closed");
        return c;
    }

    private void closeConn(String id) {
        Conn c = conns.remove(id);
        if (c == null) return;
        for (Map.Entry<String, Forward> f : forwards.entrySet()) if (id.equals(f.getValue().connId)) forwardStop(f.getKey());
        for (Map.Entry<String, Shell> s : shells.entrySet()) if (id.equals(s.getValue().connId)) s.getValue().ch.disconnect();
        try { if (c.sftp != null) c.sftp.disconnect(); } catch (Exception ignored) {}
        c.session.disconnect();
        for (Session s : c.chain) s.disconnect();
        JSObject ev = new JSObject(); ev.put("type", "conn-closed"); ev.put("connId", id); emit(ev);
        updateService();
    }

    private void updateService() {
        Context ctx = getContext();
        Intent i = new Intent(ctx, SessionService.class);
        try {
            if (conns.isEmpty()) ctx.stopService(i);
            else { i.putExtra("count", conns.size()); ContextCompat.startForegroundService(ctx, i); }
        } catch (Exception ignored) { /* app in background on newer Android: sessions still work while visible */ }
    }

    // ---------- shell ----------
    static class Utf8Stream {
        final CharsetDecoder dec = StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPLACE).onUnmappableCharacter(CodingErrorAction.REPLACE);
        ByteBuffer in = ByteBuffer.allocate(65536);
        String decode(byte[] b, int n) {
            if (in.remaining() < n) { ByteBuffer bigger = ByteBuffer.allocate(in.position() + n + 16); in.flip(); bigger.put(in); in = bigger; }
            in.put(b, 0, n); in.flip();
            CharBuffer out = CharBuffer.allocate(in.remaining() + 2);
            dec.decode(in, out, false);
            in.compact(); out.flip();
            return out.toString();
        }
    }

    private JSObject shell(String connId, JSONObject opts) throws Exception {
        Conn c = conn(connId);
        int cols = opts != null ? opts.optInt("cols", 80) : 80, rows = opts != null ? opts.optInt("rows", 24) : 24;
        ChannelShell ch = (ChannelShell) c.session.openChannel("shell");
        ch.setPtyType("xterm-256color", cols, rows, 0, 0);
        JSONObject env = opts != null ? opts.optJSONObject("env") : null;
        if (env != null) { Iterator<String> it = env.keys(); while (it.hasNext()) { String k = it.next(); ch.setEnv(k, env.optString(k)); } }
        final InputStream in = ch.getInputStream();
        OutputStream out = ch.getOutputStream();
        ch.connect(15000);
        final String sid = nextId("s");
        Shell s = new Shell(); s.ch = ch; s.out = out; s.connId = connId;
        shells.put(sid, s);
        pool.execute(() -> {
            byte[] buf = new byte[16384];
            Utf8Stream u = new Utf8Stream();
            try {
                int n;
                while ((n = in.read(buf)) >= 0) {
                    if (n == 0) continue;
                    JSObject ev = new JSObject(); ev.put("type", "data"); ev.put("sid", sid); ev.put("data", u.decode(buf, n));
                    emit(ev);
                }
            } catch (Exception ignored) {
            } finally {
                shells.remove(sid);
                JSObject ev = new JSObject(); ev.put("type", "close"); ev.put("sid", sid); emit(ev);
            }
        });
        JSObject r = new JSObject(); r.put("sid", sid); return r;
    }

    // ---------- exec ----------
    private JSObject exec(String connId, String command) throws Exception {
        Conn c = conn(connId);
        ChannelExec ch = (ChannelExec) c.session.openChannel("exec");
        ch.setCommand(command);
        InputStream out = ch.getInputStream();
        InputStream err = ch.getErrStream();
        ch.connect(15000);
        ByteArrayOutputStream so = new ByteArrayOutputStream(), se = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        long deadline = System.currentTimeMillis() + 120000;
        while (true) {
            while (out.available() > 0) { int n = out.read(buf); if (n < 0) break; so.write(buf, 0, n); }
            while (err.available() > 0) { int n = err.read(buf); if (n < 0) break; se.write(buf, 0, n); }
            if (ch.isClosed() && out.available() == 0 && err.available() == 0) break;
            if (System.currentTimeMillis() > deadline) { se.write("\n[timed out]".getBytes()); break; }
            Thread.sleep(30);
        }
        int code = ch.getExitStatus();
        ch.disconnect();
        JSObject r = new JSObject();
        r.put("code", code); r.put("stdout", so.toString("UTF-8")); r.put("stderr", se.toString("UTF-8"));
        return r;
    }

    // ---------- sftp ----------

    private static JSObject statObj(SftpATTRS a) {
        JSObject o = new JSObject();
        o.put("size", a.getSize()); o.put("mode", a.getPermissions() & 07777); o.put("isDir", a.isDir()); o.put("isLink", a.isLink());
        o.put("mtime", (long) a.getMTime() * 1000L);
        return o;
    }

    @SuppressWarnings("unchecked")
    private JSArray sftpList(ChannelSftp s, String dir) throws Exception {
        Vector<ChannelSftp.LsEntry> list;
        try { list = s.ls(dir); } catch (SftpException e) { throw new CoreError("SFTP", dir + ": " + e.getMessage()); }
        List<JSObject> items = new ArrayList<>();
        for (ChannelSftp.LsEntry e : list) {
            String name = e.getFilename();
            if (".".equals(name) || "..".equals(name)) continue;
            JSObject o = statObj(e.getAttrs());
            o.put("name", name);
            items.add(o);
        }
        items.sort((x, y) -> {
            boolean dx = x.optBoolean("isDir"), dy = y.optBoolean("isDir");
            if (dx != dy) return dx ? -1 : 1;
            return x.optString("name").compareToIgnoreCase(y.optString("name"));
        });
        JSArray arr = new JSArray();
        for (JSObject o : items) arr.put(o);
        return arr;
    }

    @SuppressWarnings("unchecked")
    private void removeRecursive(ChannelSftp s, String p) throws Exception {
        try {
            SftpATTRS a = s.lstat(p);
            if (!a.isDir()) { s.rm(p); return; }
            Vector<ChannelSftp.LsEntry> list = s.ls(p);
            for (ChannelSftp.LsEntry e : list) {
                String n = e.getFilename();
                if (".".equals(n) || "..".equals(n)) continue;
                String child = p.endsWith("/") ? p + n : p + "/" + n;
                if (e.getAttrs().isDir() && !e.getAttrs().isLink()) removeRecursive(s, child); else s.rm(child);
            }
            s.rmdir(p);
        } catch (SftpException e) { throw new CoreError("SFTP", e.getMessage()); }
    }

    private String sftpRead(ChannelSftp s, String path, JSONObject opts) throws Exception {
        long max = opts != null ? opts.optLong("maxBytes", 5L * 1024 * 1024) : 5L * 1024 * 1024;
        try {
            long size = s.stat(path).getSize();
            if (size > max) throw new CoreError("TOO_LARGE", "File is " + size + " bytes (limit " + max + ")");
            try (InputStream in = s.get(path)) {
                ByteArrayOutputStream bo = new ByteArrayOutputStream();
                byte[] buf = new byte[32768]; int n;
                while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
                return Base64.encodeToString(bo.toByteArray(), Base64.NO_WRAP);
            }
        } catch (SftpException e) { throw new CoreError("SFTP", e.getMessage()); }
    }

    private boolean sftpWrite(ChannelSftp s, String path, String b64, JSONObject opts) throws Exception {
        boolean append = opts != null && opts.optBoolean("append", false);
        byte[] data = Base64.decode(b64 == null ? "" : b64, Base64.DEFAULT);
        try { s.put(new java.io.ByteArrayInputStream(data), path, append ? ChannelSftp.APPEND : ChannelSftp.OVERWRITE); }
        catch (SftpException e) { throw new CoreError("SFTP", e.getMessage()); }
        return true;
    }

    private String downloadToDevice(ChannelSftp s, String remote, String name) throws Exception {
        try (InputStream in = s.get(remote)) { return saveToDevice(name, in, "application/octet-stream"); }
        catch (SftpException e) { throw new CoreError("SFTP", e.getMessage()); }
    }

    /** Saves into Downloads/ZealTerm (MediaStore on Android 10+, app folder otherwise). */
    private String saveToDevice(String name, InputStream in, String mime) throws Exception {
        // names come from the remote server: strip path separators so "../x" can't escape the folder
        name = name == null ? "download" : name.replaceAll("[\\\\/:*?\"<>|\\x00]", "_");
        if (name.isEmpty() || name.equals(".") || name.equals("..")) name = "download";
        Context ctx = getContext();
        byte[] buf = new byte[65536]; int n;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/ZealTerm");
            Uri uri = ctx.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            if (uri == null) throw new CoreError("SAVE_FAILED", "Could not create file in Downloads");
            try (OutputStream out = ctx.getContentResolver().openOutputStream(uri)) { while ((n = in.read(buf)) > 0) out.write(buf, 0, n); }
            return "Downloads/ZealTerm/" + name;
        }
        File dir = new File(ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "ZealTerm");
        dir.mkdirs();
        File f = new File(dir, name);
        try (OutputStream out = new FileOutputStream(f)) { while ((n = in.read(buf)) > 0) out.write(buf, 0, n); }
        return f.getAbsolutePath();
    }

    // ---------- port forwarding ----------
    private JSObject forwardStart(String connId, JSONObject rule) throws Exception {
        Conn c = conn(connId);
        Forward f = new Forward();
        f.connId = connId;
        f.type = rule.optString("type", "L");
        f.bindHost = str(rule, "bindHost") == null ? "127.0.0.1" : str(rule, "bindHost");
        f.bindPort = rule.optInt("bindPort", 0);
        f.destHost = str(rule, "destHost") == null ? "127.0.0.1" : str(rule, "destHost");
        f.destPort = rule.optInt("destPort", 0);
        try {
            if ("L".equals(f.type)) f.bindPort = c.session.setPortForwardingL(f.bindHost, f.bindPort, f.destHost, f.destPort);
            else if ("R".equals(f.type)) c.session.setPortForwardingR(f.bindHost, f.bindPort, f.destHost, f.destPort);
            else if ("D".equals(f.type)) startSocks(c.session, f);
            else throw new CoreError("BAD_RULE", "Unknown forward type");
        } catch (JSchException e) { throw new CoreError("BIND_FAILED", e.getMessage()); }
        catch (java.io.IOException e) { throw new CoreError("BIND_FAILED", e.getMessage()); }
        String id = nextId("f");
        forwards.put(id, f);
        JSObject r = new JSObject(); r.put("fwdId", id); r.put("bindPort", f.bindPort); return r;
    }

    private void forwardStop(String id) {
        Forward f = forwards.remove(id);
        if (f == null) return;
        Conn c = conns.get(f.connId);
        try {
            if ("L".equals(f.type) && c != null) c.session.delPortForwardingL(f.bindHost, f.bindPort);
            else if ("R".equals(f.type) && c != null) c.session.delPortForwardingR(f.bindPort);
            else if (f.socks != null) f.socks.close();
        } catch (Exception ignored) {}
    }

    private JSArray listForwards() {
        JSArray arr = new JSArray();
        for (Map.Entry<String, Forward> e : forwards.entrySet()) {
            Forward f = e.getValue();
            JSObject o = new JSObject();
            o.put("fwdId", e.getKey()); o.put("connId", f.connId); o.put("type", f.type); o.put("bindHost", f.bindHost); o.put("bindPort", f.bindPort);
            o.put("destHost", f.destHost); o.put("destPort", f.destPort);
            arr.put(o);
        }
        return arr;
    }

    /** SOCKS5 (no auth, CONNECT) server that tunnels each connection through direct-tcpip channels. */
    private void startSocks(final Session session, final Forward f) throws java.io.IOException {
        final ServerSocket ss = new ServerSocket();
        ss.setReuseAddress(true);
        ss.bind(new InetSocketAddress(InetAddress.getByName(f.bindHost), f.bindPort));
        f.socks = ss;
        f.bindPort = ss.getLocalPort();
        pool.execute(() -> {
            while (!ss.isClosed()) {
                try {
                    final Socket sock = ss.accept();
                    pool.execute(() -> handleSocks(session, sock));
                } catch (Exception e) { break; }
            }
        });
    }

    private void handleSocks(Session session, Socket sock) {
        try {
            InputStream in = sock.getInputStream();
            OutputStream out = sock.getOutputStream();
            if (in.read() != 5) { sock.close(); return; }
            int nm = in.read();
            for (int i = 0; i < nm; i++) in.read();
            out.write(new byte[]{5, 0}); out.flush();
            byte[] hdr = new byte[4];
            readFully(in, hdr);
            if (hdr[1] != 1) { out.write(new byte[]{5, 7, 0, 1, 0, 0, 0, 0, 0, 0}); sock.close(); return; }
            String host;
            if (hdr[3] == 1) { byte[] ip = new byte[4]; readFully(in, ip); host = (ip[0] & 255) + "." + (ip[1] & 255) + "." + (ip[2] & 255) + "." + (ip[3] & 255); }
            else if (hdr[3] == 3) { int l = in.read(); byte[] d = new byte[l]; readFully(in, d); host = new String(d, StandardCharsets.US_ASCII); }
            else if (hdr[3] == 4) { byte[] ip = new byte[16]; readFully(in, ip); host = InetAddress.getByAddress(ip).getHostAddress(); }
            else { sock.close(); return; }
            byte[] pb = new byte[2]; readFully(in, pb);
            int port = ((pb[0] & 255) << 8) | (pb[1] & 255);
            ChannelDirectTCPIP ch = (ChannelDirectTCPIP) session.openChannel("direct-tcpip");
            ch.setHost(host); ch.setPort(port);
            ch.setInputStream(in);
            ch.setOutputStream(out);
            try { ch.connect(10000); }
            catch (JSchException e) { out.write(new byte[]{5, 5, 0, 1, 0, 0, 0, 0, 0, 0}); sock.close(); return; }
            out.write(new byte[]{5, 0, 0, 1, 0, 0, 0, 0, 0, 0}); out.flush();
            while (!ch.isClosed() && !sock.isClosed()) Thread.sleep(200);
            ch.disconnect(); sock.close();
        } catch (Exception e) {
            try { sock.close(); } catch (Exception ignored) {}
        }
    }

    private static void readFully(InputStream in, byte[] b) throws java.io.IOException {
        int off = 0;
        while (off < b.length) { int n = in.read(b, off, b.length - off); if (n < 0) throw new java.io.EOFException(); off += n; }
    }

    // ---------- connection doctor ----------
    private JSObject resolveHost(String host) {
        JSObject r = new JSObject();
        try {
            JSArray arr = new JSArray();
            for (InetAddress ia : InetAddress.getAllByName(host)) arr.put(ia.getHostAddress());
            r.put("ok", true); r.put("addresses", arr);
        } catch (Exception e) { r.put("ok", false); r.put("error", "ENOTFOUND"); }
        return r;
    }

    private JSObject probeTcp(String host, int port, int timeoutMs) {
        JSObject r = new JSObject();
        long t0 = System.currentTimeMillis();
        try (Socket s = new Socket()) {
            s.connect(new InetSocketAddress(host, port), timeoutMs);
            s.setSoTimeout(1500);
            String banner = "";
            try { byte[] b = new byte[200]; int n = s.getInputStream().read(b); if (n > 0) banner = new String(b, 0, n, StandardCharsets.UTF_8).trim(); } catch (Exception ignored) {}
            r.put("state", "open"); r.put("banner", banner);
        } catch (java.net.SocketTimeoutException e) { r.put("state", "timeout");
        } catch (java.net.ConnectException e) { r.put("state", (e.getMessage() != null && e.getMessage().contains("refused")) ? "refused" : "error"); r.put("error", e.getMessage());
        } catch (Exception e) { r.put("state", "error"); r.put("error", e.getMessage()); }
        r.put("ms", System.currentTimeMillis() - t0);
        return r;
    }

    // ---------- http (sync server + AI APIs, no CORS on native) ----------
    private JSObject http(JSONObject req) throws Exception {
        URL url = new URL(req.getString("url"));
        HttpURLConnection c = (HttpURLConnection) url.openConnection();
        c.setConnectTimeout(20000); c.setReadTimeout(120000);
        String method = req.optString("method", "GET");
        c.setRequestMethod(method);
        JSONObject headers = req.optJSONObject("headers");
        if (headers != null) { Iterator<String> it = headers.keys(); while (it.hasNext()) { String k = it.next(); c.setRequestProperty(k, headers.optString(k)); } }
        String body = str(req, "body");
        if (body != null && !"GET".equals(method)) {
            c.setDoOutput(true);
            try (OutputStream o = c.getOutputStream()) { o.write(body.getBytes(StandardCharsets.UTF_8)); }
        }
        int status = c.getResponseCode();
        InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        if (in != null) { byte[] buf = new byte[16384]; int n; while ((n = in.read(buf)) > 0) bo.write(buf, 0, n); in.close(); }
        c.disconnect();
        JSObject r = new JSObject(); r.put("status", status); r.put("body", bo.toString("UTF-8"));
        return r;
    }

    // ---------- secure storage (Android Keystore AES-GCM) ----------
    private static final String KS_ALIAS = "zealterm_secure";
    private SecretKey ksKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (!ks.containsAlias(KS_ALIAS)) {
            KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            kg.init(new KeyGenParameterSpec.Builder(KS_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build());
            kg.generateKey();
        }
        return (SecretKey) ks.getKey(KS_ALIAS, null);
    }
    private SharedPreferences prefs() { return getContext().getSharedPreferences("zealterm_secure", Context.MODE_PRIVATE); }
    private void secureSet(String key, String value) throws Exception {
        if (key == null) return;
        if (value == null) { prefs().edit().remove(key).apply(); return; }
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, ksKey());
        byte[] ct = c.doFinal(value.getBytes(StandardCharsets.UTF_8));
        String packed = Base64.encodeToString(c.getIV(), Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP);
        prefs().edit().putString(key, packed).apply();
    }
    private String secureGet(String key) {
        try {
            String packed = prefs().getString(key, null);
            if (packed == null) return null;
            String[] p = packed.split(":");
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, ksKey(), new GCMParameterSpec(128, Base64.decode(p[0], Base64.NO_WRAP)));
            return new String(c.doFinal(Base64.decode(p[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
        } catch (Exception e) { return null; }
    }

    @Override
    protected void handleOnDestroy() {
        for (String id : new ArrayList<>(conns.keySet())) closeConn(id);
        pool.shutdownNow(); writer.shutdownNow(); flusher.shutdownNow();
    }
}
