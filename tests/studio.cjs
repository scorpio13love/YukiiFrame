/** End-to-end test against a running studio with a ready LCM pipeline.
 * Requires Playwright and Chrome. Creates two real jobs and releases the model.
 */
const {chromium} = require("playwright");
const assert = require("node:assert/strict");

(async () => {
  const browser = await chromium.launch({channel: "chrome", headless: true});
  try {
    const page = await browser.newPage({baseURL:process.env.YUKII_URL||"http://127.0.0.1:7821",viewport:{width:1440, height:900}});
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto("/", {waitUntil:"networkidle"});
    await page.fill('#title','雪景 · 图片测试');
    const model = await page.locator("#model option").allTextContents();
    const lcm = model.find(name => name.includes("LCM_Dreamshaper"));
    assert.ok(lcm, "Install the LCM DreamShaper pipeline before this test");
    await page.selectOption("#model", {label:lcm});

    async function run(mode) {
      const started = Date.now();
      const submitted = page.waitForResponse(r => r.url().endsWith("/api/jobs") &&
        r.request().method() === "POST");
      await page.click("#run");
      const response = await submitted;
      const job = await response.json();
      assert.equal(response.status(), 202, job.error);
      assert.equal(job.mode, mode);
      await page.waitForFunction(id => {
        const el = document.querySelector("#result");
        return (el.src.includes(id) && el.naturalWidth > 0) ||
          document.querySelector("#state").textContent.includes("失败");
      }, job.id, {timeout:180000});
      const result = await (await page.request.get("/api/jobs/" + job.id)).json();
      console.log(mode, job.id, Date.now()-started, "ms", result.status);
      assert.equal(result.status, "done", result.error || "");
      assert.equal(await page.locator("#result").evaluate(el => el.naturalWidth),512);
      assert.equal(result.seed,42);
      if (mode === "img2img") {
        assert.ok((await page.request.get(result.input_url)).ok());
      }
      if (process.env.YUKII_CAPTURE) await page.screenshot({path:".local/" + mode + ".png"});
      return job.id;
    }

    const first = await run("txt2img");
    await page.click("#history");
    await page.locator('[data-job="'+first+'"]').getByText("固定到画布", {exact:true}).click();
    await page.locator(".reference .use").click();
    await page.fill("#prompt","a tiny red cabin in a snowy pine forest, blue twilight, glowing windows, northern lights, delicate watercolor");
    await run("img2img");
    await page.reload({waitUntil:"networkidle"});
    await page.waitForSelector(".reference");
    await page.waitForSelector("#result:visible");
    await page.click("#gpu");
    const unload = page.waitForResponse(r => r.url().endsWith("/api/unload"));
    await page.getByText("释放模型", {exact:true}).click();
    assert.equal((await (await unload).json()).released,true);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch(error => {console.error(error);process.exitCode=1});
