// Standalone client build for the Vercel deployment of the Restaurant QR
// Ordering System.
//
// Run from this directory (`src/`): `bun ./build.mjs`
//
// Same bundle shape as the Space SDK's `buildClient` (production React +
// Tailwind, entry `client/index.html` -> `../public`), with two differences
// for the standalone deployment:
//   - `@hatch/space-sdk/client` is redirected to the local `space-shim.tsx`
//     (SafeAreaTopScrim only — the app's other SDK import, the `actionFields`
//     macro, still reads `server/src/actions.ts` from this directory).
//   - The `api.ts` in this tree posts to `/api/actions` instead of the Space
//     runtime's `./actions` endpoint.
//
// This builds ONLY the Vercel package's `public/` output. It does not build,
// publish, or touch the Muse web artifact itself.
import { basename, join } from "node:path";
import tailwindPlugin from "bun-plugin-tailwind";

const OUTDIR = "../public";

const result = await Bun.build({
  entrypoints: ["./client/index.html"],
  outdir: OUTDIR,
  minify: true,
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
    __HATCH_SPACE_PLATFORM_VERSION__: JSON.stringify(33),
  },
  naming: {
    asset: "assets/[name]-[hash].[ext]",
    chunk: "assets/[name]-[hash].[ext]",
    entry: "[name].[ext]",
  },
  plugins: [
    {
      name: "space-sdk-shim",
      setup(build) {
        build.onResolve({ filter: /^@hatch\/space-sdk\/client$/ }, () => ({
          path: join(import.meta.dir, "client/src/space-shim.tsx"),
        }));
      },
    },
    tailwindPlugin,
  ],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  throw new Error("client build failed; see logged diagnostics");
}

// Bun writes imported assets to `assets/<name>-<hash>.<ext>` but emits the
// JS/CSS import URL as a bare `./<name>-<hash>.<ext>` — without the `assets/`
// prefix. Re-prefix only those bare imported-asset URLs to `./assets/...`
// (same workaround the SDK build applies).
const assetFiles = result.outputs
  .filter((output) => output.kind === "asset")
  .map((output) => basename(output.path));
for (const output of result.outputs) {
  if (!/\.(js|css|html)$/.test(output.path)) continue;
  let text = await output.text();
  let changed = false;
  for (const name of assetFiles) {
    const bare = `./${name}`;
    if (text.includes(bare)) {
      text = text.split(bare).join(`./assets/${name}`);
      changed = true;
    }
  }
  if (changed) await Bun.write(output.path, text);
}

console.log(
  "built:\n" + result.outputs.map((o) => "  " + o.path).join("\n"),
);
