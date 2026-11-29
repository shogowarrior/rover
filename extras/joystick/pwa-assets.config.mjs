// The app's icons, from public/icon.svg, by `npm run icons`
// (@vite-pwa/assets-generator, run through npx so that npm ci never installs
// its image library): each size on the icon's own black, with no padding,
// since the drawing keeps the rover inside the middle 60% that a launcher's
// mask leaves whole. So one 512 px icon serves as the maskable one too. The
// PNGs and favicon.ico are committed beside the SVG; run this again after
// changing it. public/manifest.webmanifest names them.
const black = { padding: 0, resizeOptions: { background: "#000000", fit: "contain" } };

export default {
  preset: {
    transparent: { sizes: [64, 192, 512], favicons: [[48, "favicon.ico"]], ...black },
    maskable: { sizes: [] }, // none of its own: pwa-512x512.png is one
    apple: { sizes: [180], ...black },
  },
  images: ["public/icon.svg"],
};
