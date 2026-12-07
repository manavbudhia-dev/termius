package in.zealcoder.zealterm;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/** Home-screen widget: shows whether each server is healthy, from the status the ZealTerm monitor reports. */
public class StatusWidget extends AppWidgetProvider {
    static final String PREFS = "zealterm_widget";

    static void requestUpdate(Context ctx) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
        int[] ids = mgr.getAppWidgetIds(new ComponentName(ctx, StatusWidget.class));
        if (ids.length == 0) return;
        Intent i = new Intent(ctx, StatusWidget.class);
        i.setAction(AppWidgetManager.ACTION_APPWIDGET_UPDATE);
        i.putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids);
        ctx.sendBroadcast(i);
    }

    @Override
    public void onUpdate(Context ctx, AppWidgetManager mgr, int[] ids) {
        final PendingResult pending = goAsync();
        final Context app = ctx.getApplicationContext();
        new Thread(() -> {
            try {
                String text = buildText(app);
                String time = new SimpleDateFormat("HH:mm", Locale.getDefault()).format(new Date());
                for (int id : ids) {
                    RemoteViews v = new RemoteViews(app.getPackageName(), R.layout.widget_status);
                    v.setTextViewText(R.id.widget_body, text);
                    v.setTextViewText(R.id.widget_time, "Updated " + time + " · tap to open");
                    Intent open = new Intent(app, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                    v.setOnClickPendingIntent(R.id.widget_root, PendingIntent.getActivity(app, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
                    mgr.updateAppWidget(id, v);
                }
            } finally { pending.finish(); }
        }).start();
    }

    static String buildText(Context ctx) {
        try {
            JSONArray src = new JSONArray(ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("sources", "[]"));
            if (src.length() == 0) return "No servers yet.\nOpen a server's Dashboard → Phone alerts → turn on \"home-screen widget\".";
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < src.length() && i < 6; i++) {
                JSONObject s = src.getJSONObject(i);
                String name = s.optString("name", "Server");
                if (sb.length() > 0) sb.append('\n');
                try {
                    JSONObject st = new JSONObject(get(s.getString("url")));
                    long age = System.currentTimeMillis() / 1000 - st.optLong("time", 0);
                    JSONArray issues = st.optJSONArray("issues");
                    if (age > 20 * 60) sb.append("⚪ ").append(name).append(": no update for ").append(age / 60).append(" min");
                    else if (st.optBoolean("ok", false)) sb.append("🟢 ").append(name).append(" · ").append(st.optInt("running", 0)).append(" apps running");
                    else {
                        sb.append("🔴 ").append(name).append(": ").append(issues != null && issues.length() > 0 ? issues.getString(0) : "problem");
                        if (issues != null && issues.length() > 1) sb.append(" (+").append(issues.length() - 1).append(" more)");
                    }
                } catch (Exception e) { sb.append("⚪ ").append(name).append(": can't reach sync server"); }
            }
            return sb.toString();
        } catch (Exception e) { return "ZealTerm"; }
    }

    static String get(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(10000); c.setReadTimeout(10000);
        try (InputStream in = c.getResponseCode() >= 400 ? c.getErrorStream() : c.getInputStream()) {
            if (c.getResponseCode() >= 400) throw new Exception("HTTP " + c.getResponseCode());
            ByteArrayOutputStream bo = new ByteArrayOutputStream(); byte[] b = new byte[4096]; int n;
            while ((n = in.read(b)) > 0) bo.write(b, 0, n);
            return bo.toString("UTF-8");
        } finally { c.disconnect(); }
    }
}
