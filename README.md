# Pegasi

**Astrophotography stacking in your browser. No installs, no uploads.**

Pegasi aligns and combines multiple night-sky exposures to reduce noise and reveal faint detail. All processing happens on your own device: your photos are never sent to a server.

Live: [https://stack.skyfov.space](https://pegasi-eight.vercel.app/)

## Features

- Import RAW, TIFF (8/16-bit), JPG and PNG
- Automatic star detection and alignment
- Stacking methods: average, median, kappa-sigma clipping
- Dark, flat and bias calibration
- Freeze Ground for landscape astrophotos shot on a fixed tripod
- Background extraction to remove light pollution gradients and vignetting
- Strip-based processing designed for 100+ frames
- 16-bit TIFF export
- Mobile-friendly, Apple-style interface

### Planned

- RAW support (NEF, CR2, ARW)

## How to use

1. Add your light frames (and darks, flats and bias frames if you have them).
2. Pick a reference frame and exclude any bad frames.
3. Optional: turn on Freeze Ground and paint the sky area.
4. Choose a stacking method and press **Stack**.
5. Optional: run Background Extraction.
6. Export the result.

## Tips

- A desktop browser is recommended for large stacks. Phones have limited memory.
- Keep enough free disk space, as temporary data is cached in the browser.
- For Freeze Ground, do not move the tripod between frames.
- For wide Milky Way shots, start background extraction with polynomial degree 1.

## Tech stack

React, TypeScript, Vite, Web Workers (Comlink), Origin Private File System, Cloudflare Pages.

## Run locally

```bash
git clone <your-repo-url>
cd <your-repo-folder>
npm install
npm run dev
```

Build for production with `npm run build`.

## Contributing

Bug reports and pull requests are welcome. When reporting a problem, include your browser, device, image size and number of frames.

## License

Add your chosen license here.
