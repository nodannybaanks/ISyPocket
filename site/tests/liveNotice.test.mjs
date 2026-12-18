// Unit tests for the paused-live-agent notice. Run: node --test tests/
import test from "node:test";
import assert from "node:assert/strict";
import { liveNoticeCopy, liveNoticeState, RECHECK_SECONDS } from "../src/lib/liveNotice.js";

test("the notice shows while the live agent is paused", () => {
  assert.equal(liveNoticeState(undefined, "paused"), "paused");
  assert.equal(liveNoticeState("checking", "paused"), "paused");
  assert.equal(liveNoticeState("live", "paused"), "paused");
});

test("it says the agent is back only after it was paused during the visit", () => {
  assert.equal(liveNoticeState("paused", "live"), "back");
  assert.equal(liveNoticeState("back", "live"), "back");
  assert.equal(liveNoticeState("checking", "live"), null);
  assert.equal(liveNoticeState(undefined, "live"), null);
  assert.equal(liveNoticeState(undefined, "checking"), null);
});

test("the paused copy promises no return date and explains how to find out", () => {
  for (const english of [false, true]) {
    const copy = liveNoticeCopy("paused", { english });
    const text = `${copy.title} ${copy.body} ${copy.when}`;
    assert.match(text, english ? /no return date yet/ : /Aún no tiene fecha de regreso/);
    assert.ok(text.includes(String(RECHECK_SECONDS)));
    assert.doesNotMatch(text, /\b(19|20|21|22|23|24|25|26|27|28|29|30|31) (de )?(dic|dec)/i);
  }
});

test("the back copy differs for simple and technical mode", () => {
  assert.match(liveNoticeCopy("back", { simple: true }).body, /app/);
  assert.match(liveNoticeCopy("back", { english: true }).title, /back/);
  assert.equal(liveNoticeCopy(null), null);
  assert.equal(liveNoticeCopy("live"), null);
});

test("the paused copy only offers the ready-made examples when they can run", () => {
  assert.match(liveNoticeCopy("paused").body, /ejemplos listos/);
  assert.doesNotMatch(liveNoticeCopy("paused", { examplesReady: false }).body, /ejemplos/);
  assert.doesNotMatch(liveNoticeCopy("paused", { english: true, examplesReady: false }).body, /examples/);
});
