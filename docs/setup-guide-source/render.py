import sys, asyncio, subprocess, os
from playwright.async_api import async_playwright
FPS = 30
async def scene(pw, name, D):
    b = await pw.chromium.launch(); pg = await b.new_page(viewport={"width":1920,"height":1080})
    await pg.goto("file://" + os.path.abspath("index.html")); await pg.evaluate("document.fonts.ready")
    tmp = f"out/{name}.tmp.mp4"
    ff = subprocess.Popen(["ffmpeg","-y","-loglevel","error","-f","image2pipe","-framerate",str(FPS),"-c:v","mjpeg","-i","-",
        "-c:v","libx264","-crf","18","-preset","veryfast","-pix_fmt","yuv420p","-r",str(FPS),tmp], stdin=subprocess.PIPE)
    for f in range(round(D*FPS)):
        await pg.evaluate(f"draw('{name}', {f/FPS})")
        ff.stdin.write(await pg.screenshot(type="jpeg", quality=92))
    ff.stdin.close(); rc = ff.wait(); await b.close()
    if rc == 0: os.replace(tmp, f"out/{name}.mp4")
    print(name, rc, flush=True)
async def main():
    os.makedirs("out", exist_ok=True)
    async with async_playwright() as pw:
        b = await pw.chromium.launch(); pg = await b.new_page(); await pg.goto("file://" + os.path.abspath("index.html"))
        scenes = await pg.evaluate("SCENES"); await b.close()
        want = sys.argv[1:] or [s[0] for s in scenes]
        sem = asyncio.Semaphore(4)
        async def run(n, D):
            async with sem: await scene(pw, n, D)
        await asyncio.gather(*[run(n, D) for n, D in scenes if n in want])
asyncio.run(main())
