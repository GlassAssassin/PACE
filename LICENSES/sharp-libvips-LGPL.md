# sharp and libvips

The server re-encodes uploaded pictures with [sharp](https://sharp.pixelplumbing.com/) (spec/10 §10.8).

- **sharp** itself is licensed under **Apache-2.0**.
- sharp's prebuilt package for each platform (on this computer `@img/sharp-win32-x64`) declares
  **Apache-2.0 AND LGPL-3.0-or-later**. The LGPL part is **libvips** and the image libraries it is
  built with. They are shipped inside that package as separate shared libraries
  (`lib/libvips-42.dll`, `lib/libvips-cpp-*.dll`), which sharp loads when the server starts.

How PACE uses it, and why that fits the licence policy (spec/12 §12.5):

- The libraries are **used unmodified**, exactly as the npm package ships them.
- They are **kept separate**: they live in the package's own folder under `node_modules`, with the
  licence and notices the package ships (`LICENSE` in `@img/sharp-win32-x64`; the full list of what
  libvips is built from, with each licence, is in the sharp project's `THIRD-PARTY-NOTICES`).
  Nothing of them is copied into this repository or into the built web app.
- They are **replaceable**: anyone may swap in their own build of libvips, which is what the LGPL
  asks for. sharp documents how (a globally installed libvips is used when it is found).
- They run **on the server only**. No LGPL code is sent to the browser.

The licence check (`scripts/license-check.mjs`) lists the platform package under its reviewed
entries, with this reason. No GPL or AGPL code is involved.

The alternative that avoids LGPL altogether is to decode PNG, JPEG and WebP with separate
permissively licensed decoders (`pngjs`, `jpeg-js`, a WebAssembly build of libwebp). It was not
chosen because those decoders are slower, cover fewer real-world files (CMYK and progressive
JPEGs, 16-bit and interlaced PNGs, animated WebP) and have no shared limit on how much a file may
unpack to.
