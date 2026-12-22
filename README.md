# Listing Reel Maker

Turns a home's listing photos into a walkthrough video with camera movement and music. It runs in the visitor's browser: no server, no account, no cost.

**Open it:** https://zuryab01-cpu.github.io/listing-reel-maker/

1. Photos come from the visitor's files, or from an address looked up with the visitor's own free Apify token.
2. TinyCLIP recognizes each room, then the page picks the best shots and sorts them.
3. Depth Anything V2 Small measures depth, so the camera can move through each photo.
4. The browser renders the shots, adds text and music, and saves an MP4.

`music/` holds original tracks made with `music.py`, free to use in videos made here.

Credits: TinyCLIP (MIT), Depth Anything V2 Small (Apache 2.0), ONNX Runtime Web (MIT), Mediabunny and its AAC encoder (MPL 2.0).

Use only photos you have permission to use. Listing photos usually belong to the photographer or brokerage.
