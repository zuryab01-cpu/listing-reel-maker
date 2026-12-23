# Listing Reel Maker

Turns a home's listing photos into a vertical walkthrough video with real AI video clips and music. Free to use, no card, no server.

**Open it:** https://zuryab01-cpu.github.io/listing-reel-maker/

## How it works

1. Paste an address or Zillow link (uses your own free Apify token), choose photos, or try the sample home.
2. It recognises each room, picks the best photos and puts them in walkthrough order.
3. The best rooms become AI video clips. This runs on free public Hugging Face computers with the LTX-2.5 model, and uses each visitor's own free daily allowance. For signed-in visitors up to three rooms share one run, side by side, and are cut apart afterwards.
4. AI only saw the photo, so anything that slides in from the edges is invented. `steady.js` lines each clip up with the photo and shows only the part that is really in it. Clips that wander too far are set aside.
5. Any shot without an AI clip gets camera movement made in the browser from a depth map.
6. Everything is joined with music and saved as an MP4 on your device.

Listings are kept in your browser, so you can come back the next day and add more AI clips.

## Files

- `app.js` the page, `engine.js` drawing, `worker.js` room recognition and depth, `ai.js` AI clips and sign-in, `steady.js` the check against the photo, `save.js` saved listings
- `ai.json` the list of free AI computers to try, in order. Edit this if one disappears.
- `oauth.json` describes this site to Hugging Face for the optional sign-in
- `music.py` made the three music tracks

## Credits

LTX-2.5 by Lightricks (LTX-2.x Community License, free for businesses under $10M a year), hosted on Hugging Face Spaces by Upsampler, AlexCdDg and ukrulesok. Depth Anything V2 Small (Apache-2.0), TinyCLIP (MIT), ONNX Runtime Web (MIT), Mediabunny (MPL-2.0). Photo enlarging follows AMD FidelityFX Super Resolution 1.0 (MIT). Sample photos are CC0, from Unsplash photographers via Wikimedia Commons.

Use only photos you have permission to use. Listing photos usually belong to the photographer or brokerage.
