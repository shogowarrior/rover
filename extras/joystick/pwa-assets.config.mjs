// The app's icons, from public/icon.svg, by `npm run icons`
// (@vite-pwa/assets-generator, run through npx so that npm ci never installs
// its image library): each size on the icon's own black, with no padding,
// since the drawing keeps the rover inside the middle 60% that a launcher's
// mask leaves whole. The PNGs and favicon.ico are committed beside the SVG;
// run this again after changing it. vite.config.ts's manifest names them.
const black = { padding: 0, resizeOptions: { background: "#000000", fit: "contain" } };

export default {
  headLinkOptions: { preset: "2023" },
  preset: {
    transparent: { sizes: [64, 192, 512], favicons: [[48, "favicon.ico"]], ...black },
    maskable: { sizes: [512], ...black },
    apple: { sizes: [180], ...black },
  },
  images: ["public/icon.svg"],
};
