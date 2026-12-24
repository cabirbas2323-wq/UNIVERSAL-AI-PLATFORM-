// Gerektirir: çalışan `npm run dev` ve `playwright` paketi.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const URL_ = process.env.URL_ ?? "http://127.0.0.1:8787/";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const open = async (name) => {
  const page = await (await browser.newContext()).newPage();
  await page.goto(URL_);
  await page.fill("#name", name);
  return page;
};
const see = (page, text) => page.locator("#log div", { hasText: text }).waitFor();
const say = async (page, text) => { await page.fill("#text", text); await page.click("#send button"); };

try {
  const [ali, ayse, can] = [await open("Ali"), await open("Ayşe"), await open("Can")];
  await ali.click("#create");
  await ali.getByText("Davet kodu:").waitFor();
  const code = await ali.inputValue("#code");
  for (const guest of [ayse, can]) {
    await guest.fill("#code", code);
    await guest.click("#join");
    await guest.getByText("Bağlandı").waitFor();
  }
  await ali.getByText("Bağlı kişi: 2").waitFor();
  await say(ayse, "merhaba <b>x</b>");
  await see(ali, "Ayşe: merhaba <b>x</b>");
  await see(can, "Ayşe: merhaba <b>x</b>");
  await say(ali, "selam");
  await see(ayse, "Ali: selam");

  const lost = await open("Yok");
  await lost.fill("#code", "ZZZZZZZZ");
  await lost.click("#join");
  await lost.getByText("Oda bulunamadı").waitFor();

  await ali.close();
  await ayse.getByText("Oda kapandı").waitFor();
  // İstek sınırı: aynı adresten art arda denemeler 429 almalı.
  const statuses = [];
  for (let i = 0; i < 40; i++) {
    statuses.push((await fetch(new URL("signal?room=ZZZZZZZZ", URL_))).status);
  }
  assert.ok(statuses.includes(429), "istek sınırı çalışmıyor");
  console.log("Tüm uçtan uca testler geçti");
} finally {
  await browser.close();
}
