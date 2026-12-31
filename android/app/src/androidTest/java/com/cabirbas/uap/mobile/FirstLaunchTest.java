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

    private String js(String source) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<String> result = new AtomicReference<>();
        Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
        instrumentation.runOnMainSync(() -> webView.evaluateJavascript(source, value -> {
            result.set(value);
            done.countDown();
        }));
        assertTrue("JavaScript evaluation timed out", done.await(10, TimeUnit.SECONDS));
        return result.get();
    }

    private void waitForPage() throws Exception {
        long until = SystemClock.uptimeMillis() + 15000;
        while (SystemClock.uptimeMillis() < until) {
            if ("true".equals(js("document.title === 'Mesajlaşma | Universal AI Platform'"))) return;
            SystemClock.sleep(200);
        }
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
        File file = new File(InstrumentationRegistry.getInstrumentation().getTargetContext().getCacheDir(), "android-first-launch.png");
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
