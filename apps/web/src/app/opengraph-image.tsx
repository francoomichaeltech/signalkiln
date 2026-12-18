import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";

// The Open Graph image, generated at build: the lockup and one line on the
// dark canvas, left aligned with 80px padding, nothing else.

export const dynamic = "force-static";

export const alt = "SignalKiln: evidence for every issue and pull request";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const BAR_COLOR = "#ededed";

/** The mark: three bars, 4 wide, 2 apart, heights 9, 18 and 13, skewed -12 degrees. */
function OgMark() {
  const scale = 44 / 18;
  const bar = (height: number): React.CSSProperties => ({
    width: 4 * scale,
    height: height * scale,
    marginRight: 2 * scale,
    background: BAR_COLOR,
    transform: "skewX(-12deg)",
  });
  return (
    <div style={{ display: "flex", alignItems: "flex-end", height: 44 }}>
      <div style={bar(9)} />
      <div style={bar(18)} />
      <div style={bar(13)} />
    </div>
  );
}

export default async function OpenGraphImage() {
  const regular = await readFile(join(process.cwd(), "assets", "fonts", "Geist-Regular.ttf"));
  const semibold = await readFile(join(process.cwd(), "assets", "fonts", "Geist-SemiBold.ttf"));
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        background: "#0a0a0a",
        color: "#ededed",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        alignItems: "flex-start",
        padding: "80px",
        fontFamily: "Geist",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
        <OgMark />
        <div style={{ fontSize: 44, fontWeight: 600, letterSpacing: "-0.02em" }}>SignalKiln</div>
      </div>
      <div style={{ fontSize: 36, marginTop: 24 }}>Evidence for every issue and pull request</div>
    </div>,
    {
      ...size,
      fonts: [
        { name: "Geist", data: regular, weight: 400 },
        { name: "Geist", data: semibold, weight: 600 },
      ],
    },
  );
}
