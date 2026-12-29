import assert from "node:assert/strict";
import { join } from "node:path";

export async function trioSmoke({ pages, fixture, posts, output }) {
  const trio = await Promise.all(
    pages.map(async (parent) => {
      const popup = parent.context().waitForEvent("page");
      await parent.press('a[href="/messages-trio"]', "Enter");
      const page = await popup;
      page.setDefaultTimeout(18000);
      await page.waitForSelector("#origin");
      return page;
    }),
  );
  assert.equal(new Set(trio.map((p) => p.context())).size, 3);
  const [owner, a, b] = trio;
  const action = async (p, id, ok = true) => {
    p.once("dialog", (d) => (ok ? d.accept() : d.dismiss()));
    await p.click(id);
  };
  const finished = async () => {
    for (const p of trio) {
      await p.waitForSelector("#retry");
      assert.equal(await p.locator(".bubble").count(), 0);
      assert.equal(await p.inputValue("#message"), "");
      assert.ok(await p.isDisabled("#send"));
    }
  };
  async function open() {
    for (const p of trio) await p.fill("#origin", fixture.origin);
    const firstGrant=await fixture.issueGrant(), secondGrant=await fixture.issueGrant();
    await owner.fill("#token1", firstGrant);
    await owner.fill("#token2", firstGrant);
    const beforeDuplicate=posts.filter(p => p.path.endsWith("/create")).length;
    await owner.click("#create");
    await owner.waitForFunction(()=>document.querySelector("#feedback").textContent.includes("doğrulanamadı"));
    assert.equal(posts.filter(p=>p.path.endsWith("/create")).length,beforeDuplicate,"duplicate grants must be rejected before any create POST");
    await owner.fill("#token1", firstGrant);
    await owner.fill("#token2", secondGrant);
    await action(owner, "#create");
    await owner.waitForSelector("#slot1");
    assert.equal(await owner.inputValue("#token1"), "");
    assert.equal(await owner.inputValue("#token2"), "");
    const codes = await Promise.all(
      ["#slot1", "#slot2"].map((id) => owner.inputValue(id)),
    );
    assert.notEqual(JSON.parse(codes[0]).pair, JSON.parse(codes[1]).pair);
    // Existing owner polls can continue while a guest rejects malformed
    // invitations; count join dispatches rather than unrelated polling.
    const count = posts.filter(p=>p.path.endsWith("/join")).length;
    for (const raw of [
      codes[0].replace('"v":3', '"v":1'),
      codes[0].replace('{"v":3', '{"v":2,"v":3'),
      codes[0].replace(fixture.origin, "https://not-the-origin.invalid"),
    ]) {
      await a.fill("#join-code", raw);
      await a.click("#join");
      assert.ok((await a.textContent("#feedback")).includes("doğrulanamadı"));
    }
    assert.equal(posts.filter(p=>p.path.endsWith("/join")).length, count);
    for (const [i, p] of [a, b].entries()) {
      await p.fill("#join-code", codes[i]);
      await p.click("#join");
      await p.waitForSelector("#accept");
      assert.ok(await p.isDisabled("#send"));
      assert.ok(await owner.isHidden("#confirm"));
      await p.press("#accept", "Enter");
    }
    await owner.waitForSelector("#confirm");
    assert.ok(await a.isDisabled("#send"));
    await owner.click("#confirm");
    for (const p of trio) await p.waitForSelector("#send:enabled");
    for (const value of codes)
      assert.ok(!JSON.stringify(posts).includes(JSON.parse(value).invitation));
    console.log(
      "PASS three independent contexts, validated invitations, both opt-ins and owner approval",
    );
  }
  try {
    await open();
    // A separate live private pair shares the same browser contexts as the trio.
    const [privateOwner, privateGuest] = pages;
    await privateOwner.click("#create");
    await privateOwner.fill("#origin", fixture.origin);
    await privateOwner.fill("#token", await fixture.issueGrant());
    await privateOwner.click("#start");
    await privateOwner.waitForSelector("#code");
    const privateCode = await privateOwner.inputValue("#code");
    await privateGuest.click("#join");
    if (await privateGuest.isVisible("#origin"))
      await privateGuest.fill("#origin", fixture.origin);
    await privateGuest.fill("#guest-code", privateCode);
    await privateGuest.click("#start");
    for (const p of [privateOwner, privateGuest])
      await p.waitForSelector("#message:enabled");
    const legacy =
      '/all {"v":3,"kind":"sharing","step":"request","text":"never-forward-451"}';
    await privateGuest.fill("#message", legacy);
    await privateGuest.press("#message", "Enter");
    await privateOwner.getByText(legacy, { exact: true }).waitFor();
    const messages = [
      "Harita üzerindeki ışıkları deneyelim.",
      "İkinci bölüm hazır.",
      "Yeni sahneyi birlikte inceleyelim.",
    ];
    await a.fill("#message", messages[1]);
    await action(a, "#send", false);
    assert.equal(await owner.locator(".bubble").count(), 0);
    for (const [i, p] of trio.entries()) {
      await p.fill("#message", messages[i]);
      await action(p, "#send");
      for (const q of trio)
        await q.getByText(messages[i], { exact: true }).waitFor();
    }
    for (const p of trio) {
      assert.equal(await p.locator(".bubble").count(), 3);
      assert.ok((await p.textContent("#log")).includes("Misafir 1"));
      assert.ok((await p.textContent("#log")).includes("Misafir 2"));
    }
    for (const message of messages) {
      assert.ok(!JSON.stringify(posts).includes(message));
      for (const p of pages)
        assert.ok(!(await p.textContent("#log")).includes(message));
    }
    for (const p of trio)
      assert.ok(!(await p.textContent("#log")).includes("never-forward-451"));
    assert.ok(!JSON.stringify(posts).includes("never-forward-451"));
    console.log(
      "PASS concurrent private /all and JSON never appear in trio, trio messages absent from private windows",
    );
    await owner.screenshot({ path: join(output, "trio-dark.png") });
    await owner.click("#theme");
    await owner.screenshot({ path: join(output, "trio-light.png") });
    await a.setViewportSize({ width: 360, height: 800 });
    assert.ok(
      await a.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await a.screenshot({
      path: join(output, "trio-mobile.png"),
      fullPage: true,
    });
    await a.fill("#message", "iptal edildi");
    await b.click("#stop");
    await finished();
    console.log(
      "PASS explicit group messages both directions, isolation, narrow, keyboard, guest revoke and cohort close",
    );
    await privateOwner.fill("#message", "still-private");
    await privateOwner.press("#message", "Enter");
    await privateGuest.getByText("still-private", { exact: true }).waitFor();
    await action(privateOwner, "#leave");
    for (const p of trio) await p.click("#retry");
    await open();
    await owner.click("#stop");
    await finished();
    console.log("PASS renewed cohort and owner close");
    for (const p of trio) await p.click("#retry");
    await open();
    // Local transport fault fixture: duplicate exactly one already sealed frame.
    await a.evaluate(() => {
      const original = RTCDataChannel.prototype.send;
      RTCDataChannel.prototype.send = function (data) {
        RTCDataChannel.prototype.send = original;
        original.call(this, data);
        original.call(this, data);
      };
    });
    await a.fill("#message", "rtc-duplicate-once");
    await action(a, "#send");
    await finished();
    assert.ok(!JSON.stringify(posts).includes("rtc-duplicate-once"));
    console.log(
      "PASS repeated RTC frame retires cohort without private fallback",
    );
    for(const grant of fixture.issuedGrants)assert.ok(!JSON.stringify(posts).includes(grant),"scoped grants must not enter signaling POST bodies");
  } catch (e) {
    for (const p of trio)
      console.log(
        await p.textContent("#state"),
        await p.textContent("#feedback"),
        await p.textContent("#members"),
      );
    throw e;
  }
}
