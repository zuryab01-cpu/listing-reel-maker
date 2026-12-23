# Listing Reel Maker

Turns a home's listing photos into a vertical walkthrough video, filmed in 3D, with music. Free to use, no card, no server, no daily limit.

**Open it:** https://zuryab01-cpu.github.io/listing-reel-maker/

## How it works

1. Paste an address or Zillow link (uses your own free Apify token), choose photos, or try the sample home.
2. It recognises each room, picks the best photos and puts them in walkthrough order.
3. Each photo becomes a small 3D set. A depth model works out how far away everything is, `scene.js` separates the near objects from what is behind them, and a fill model paints in what the objects were hiding.
4. A real camera path moves through that set: walk forward, step back, slide or rise. Near things pass by faster than far things, straight lines stay straight, and every visible detail comes from the photo.
5. Small photos are sharpened so they hold up at full reel size.
6. Everything is joined with music and saved as an MP4 on your device.

All of this runs in the browser. With a graphics card (WebGPU) it uses the better depth model, the AI fill and the sharpening. Without one it falls back to a lighter version.

AI video clips are an optional extra (beta). They run on free public Hugging Face computers with the LTX-2.5 model and use each visitor's own free daily allowance. `steady.js` lines each clip up with the photo and hides anything the AI invented at the edges.

Listings are kept in your browser, so you can come back later.

## Files

- `app.js` the page, `engine.js` drawing and camera moves, `scene.js` photo to 3D set, `worker.js` the on-device AI models, `ai.js` AI clips and sign-in, `steady.js` the check against the photo, `save.js` saved listings
- `models/` the on-device models, split into parts
- `ai.json` the list of free AI computers to try, in order. Edit this if one disappears.
- `oauth.json` describes this site to Hugging Face for the optional sign-in
- `music.py` made the three music tracks

## Credits

Depth Anything V2 Small (Apache-2.0), MI-GAN by Picsart AI Research (MIT), Real-ESRGAN general x4v3 (BSD-3-Clause), TinyCLIP (MIT), ONNX Runtime Web (MIT), Mediabunny (MPL-2.0). Photo enlarging follows AMD FidelityFX Super Resolution 1.0 (MIT). AI clips: LTX-2.5 by Lightricks (LTX-2.x Community License, free for businesses under $10M a year), hosted on Hugging Face Spaces by Upsampler, AlexCdDg and ukrulesok. Sample photos are CC0, from Unsplash photographers via Wikimedia Commons.

Use only photos you have permission to use. Listing photos usually belong to the photographer or brokerage.
