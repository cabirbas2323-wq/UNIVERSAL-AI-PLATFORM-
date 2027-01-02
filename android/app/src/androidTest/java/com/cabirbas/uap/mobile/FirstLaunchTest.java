package com.cabirbas.uap.mobile;

import android.app.Instrumentation;
import android.graphics.Bitmap;
import android.os.SystemClock;
import android.webkit.WebView;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import java.io.FileOutputStream;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public final class FirstLaunchTest {
    private ActivityScenario<MainActivity> scenario;
    private MainActivity activity;
    private WebView webView;

    @Before public void launch() {
        scenario = ActivityScenario.launch(MainActivity.class);
        scenario.onActivity(value -> {
            activity = value;
            webView = (WebView) ((android.view.ViewGroup) value.findViewById(android.R.id.content)).getChildAt(0);
        });
        assertNotNull(webView);
    }

    @After public void close() {
        if (scenario != null) scenario.close();
    }

    private File captureDir() {
        String exported = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir");
        if (exported == null || exported.isEmpty()) {
            return InstrumentationRegistry.getInstrumentation().getTargetContext().getCacheDir();
        }
        File dir = new File(exported);
        if (!dir.isDirectory() && !dir.mkdirs()) throw new AssertionError("Cannot create test output directory");
        return dir;
    }

    private String js(String source) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<String> result = new AtomicReference<>();
        Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
        CountDownLatch uiTurn = new CountDownLatch(1);
        instrumentation.runOnMainSync(() -> {
            webView.post(uiTurn::countDown);
            webView.evaluateJavascript(source, value -> {
                result.set(value);
                done.countDown();
            });
        });
        if (!done.await(10, TimeUnit.SECONDS)) {
            fail("JavaScript evaluation timed out, UI post ran=" + (uiTurn.getCount() == 0));
        }
        return result.get();
    }

    // Independent probes so a failed control cannot suppress the packaged result.
    @Test public void plainHtmlCallback() throws Exception {
        WebView packaged = webView;
        try {
            scenario.onActivity(a -> {
                WebView control = new WebView(a);
                webView = control;
                control.getSettings().setBlockNetworkLoads(true);
                control.getSettings().setAllowFileAccess(false);
                control.getSettings().setAllowContentAccess(false);
                control.getSettings().setJavaScriptEnabled(true);
                control.setWebViewClient(new android.webkit.WebViewClient());
                a.setContentView(control);
                control.loadData("<!doctype html><html><head><title>Control</title></head>"
                        + "<body><p id='fixture'>UAP local control 7351</p></body></html>",
                        "text/html", "UTF-8");
            });
            probe("plain", "Control");
            assertEquals("true", js("document.getElementById('fixture').textContent === 'UAP local control 7351'"));
        } finally {
            scenario.onActivity(a -> {
                if (webView == packaged) return;
                WebView control = webView;
                webView = packaged;
                control.stopLoading();
                a.setContentView(packaged);
                control.destroy();
            });
        }
    }

    @Test public void packagedCallback() throws Exception {
        probe("packaged", "Mesajlaşma | Universal AI Platform");
    }

    private void probe(String label, String title) throws Exception {
        long start = SystemClock.uptimeMillis();
        AtomicReference<String> state = new AtomicReference<>();
        java.util.concurrent.atomic.AtomicBoolean ready = new java.util.concurrent.atomic.AtomicBoolean();
        do {
            scenario.onActivity(a -> {
                boolean matches = title.equals(webView.getTitle());
                int progress = webView.getProgress();
                state.set(label + " progress=" + progress + " titleMatches=" + matches
                        + " attached=" + webView.isAttachedToWindow()
                        + " accelerated=" + webView.isHardwareAccelerated());
                ready.set(matches && progress == 100);
            });
            if (ready.get()) break;
            SystemClock.sleep(200);
        } while (SystemClock.uptimeMillis() - start < 15000);
        android.util.Log.i("UapProbe", state.get() + " elapsedMs=" + (SystemClock.uptimeMillis() - start));

        // Preserve the pre-evaluation screen even if the renderer never replies.
        Instrumentation inst = InstrumentationRegistry.getInstrumentation();
        Bitmap image = inst.getUiAutomation().takeScreenshot();
        boolean captured = false;
        if (image != null) {
            File path = new File(captureDir(), label + "-before-js.png");
            try (FileOutputStream out = new FileOutputStream(path)) {
                captured = image.compress(Bitmap.CompressFormat.PNG, 100, out);
            } finally { image.recycle(); }
        }
        String reply = js("1 + 1");
        android.util.Log.i("UapProbe", label + " callback=" + reply);
        assertEquals(state.get(), "2", reply);
        assertTrue(state.get(), ready.get());
        assertEquals("true", js("document.title === " + org.json.JSONObject.quote(title)));
        assertTrue(label + " screenshot unavailable", captured);
    }

    private void waitForPage() throws Exception {
        // RESUMED only describes the Activity. Avoid evaluating in the initial blank document.
        long until = SystemClock.uptimeMillis() + 15000;
        java.util.concurrent.atomic.AtomicBoolean loaded = new java.util.concurrent.atomic.AtomicBoolean();
        while (SystemClock.uptimeMillis() < until) {
            scenario.onActivity(a -> loaded.set(webView.getProgress() == 100
                    && "Mesajlaşma | Universal AI Platform".equals(webView.getTitle())));
            if (loaded.get()) break;
            SystemClock.sleep(200);
        }
        assertTrue("Native WebView did not finish loading the packaged page", loaded.get());
        do {
            if ("true".equals(js("document.title === 'Mesajlaşma | Universal AI Platform'"))) return;
            SystemClock.sleep(200);
        } while (SystemClock.uptimeMillis() < until);
        fail("Packaged messaging page did not finish loading");
    }

    @Test public void firstLaunchUsesPackagedMessagingAndTouchTargets() throws Exception {
        waitForPage();
        assertEquals("true", js("document.body.classList.contains('android-wrapper')"));
        assertEquals("true", js("getComputedStyle(document.querySelector('#create')).minHeight === '48px'"));
        assertEquals("true", js("document.querySelector('#message').getAttribute('aria-label') === 'Mesaj'"));
        assertEquals("true", js("document.querySelector('#join') !== null && document.querySelector('#send').disabled"));

        Bitmap screenshot = InstrumentationRegistry.getInstrumentation().getUiAutomation().takeScreenshot();
        assertNotNull("First launch screenshot should be available", screenshot);
        File file = new File(captureDir(), "android-first-launch.png");
        FileOutputStream output = new FileOutputStream(file);
        try { assertTrue(screenshot.compress(Bitmap.CompressFormat.PNG, 100, output)); }
        finally { output.close(); screenshot.recycle(); }
        assertTrue("Screenshot artifact is empty", file.length() > 1000);
    }

    @Test public void joinPrefillsOnlyTheUntrustedPilotSuggestion() throws Exception {
        waitForPage();
        assertEquals("true", js("localStorage.getItem('uap.messaging.trusted-origin.v1') === null"));
        js("document.querySelector('#join').click(); 'opened'");
        assertEquals("true", js("document.querySelector('#origin').value === 'https://uap-signaling-pilot.cabirbas2323.workers.dev'"));
        assertEquals("true", js("localStorage.getItem('uap.messaging.trusted-origin.v1') === null"));
    }

    @Test public void androidBackClosesDialogBeforeLeavingApp() throws Exception {
        waitForPage();
        js("document.querySelector('#join').click(); 'opened'");
        assertEquals("true", js("document.querySelector('#setup').open"));
        scenario.onActivity(MainActivity::onBackPressed);
        long until = SystemClock.uptimeMillis() + 5000;
        while (SystemClock.uptimeMillis() < until && "true".equals(js("document.querySelector('#setup').open"))) SystemClock.sleep(100);
        assertEquals("false", js("document.querySelector('#setup').open"));
        assertFalse("First back press should close the setup dialog, not exit", activity.isFinishing());
    }

    @Test public void pauseResumeKeepsPackagedEntryPointAvailable() throws Exception {
        waitForPage();
        scenario.moveToState(androidx.lifecycle.Lifecycle.State.CREATED);
        scenario.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED);
        assertEquals("true", js("document.title === 'Mesajlaşma | Universal AI Platform'"));
    }
}
