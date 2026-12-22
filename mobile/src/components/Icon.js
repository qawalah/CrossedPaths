import React from "react";
import Svg, { Path } from "react-native-svg";
import { colors } from "../theme";

// One line-icon set for the whole app (24-unit grid, same strokes as KindIcon and the web client).
const P = {
  people: ["M9 11.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4zM3 20c0-3.5 3-5.5 6-5.5s6 2 6 5.5", "M16 5.5a3 3 0 0 1 0 5.5M18.5 20c0-2.2-1-3.8-2.6-4.7"],
  route: ["M4 19c4-1 3-7 8-7s3-7 8-7", "M4 20.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM20 6.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z"],
  settings: ["M4 7h9M19 7h1M4 17h1M11 17h9", "M16 9.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM8 19.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z"],
  folder: ["M3.5 18V6.5A1.5 1.5 0 0 1 5 5h4l2 2.5h8A1.5 1.5 0 0 1 20.5 9v9a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18z"],
  camera: ["M4 8.5h3.5L9 6h6l1.5 2.5H20v10.5H4z", "M12 16.5a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4z"],
  back: ["M19 12H5M11 6l-6 6 6 6"],
  close: ["M6 6l12 12M18 6 6 18"],
  right: ["M9 6l6 6-6 6"],
  left: ["M15 6l-6 6 6 6"],
  down: ["M6 9l6 6 6-6"],
  up: ["M6 15l6-6 6 6"],
  more: ["M5 12h.01M12 12h.01M19 12h.01"],
  play: ["M8 5.5v13l10.5-6.5z"],
  pause: ["M8.5 6v12M15.5 6v12"],
  filter: ["M4 6h16M7 12h10M10 18h4"],
  sort: ["M8 5v14M4.5 15.5 8 19l3.5-3.5M16 19V5M12.5 8.5 16 5l3.5 3.5"],
  fit: ["M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"],
  pin: ["M12 21s-6.5-5.7-6.5-11.2a6.5 6.5 0 0 1 13 0C18.5 15.3 12 21 12 21z", "M12 12.1a2.3 2.3 0 1 0 0-4.6 2.3 2.3 0 0 0 0 4.6z"],
  help: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .8-1 1.5v.2M12 16.5h.01"],
  check: ["M5 12.5l4.5 4.5L19 7.5"],
  alert: ["M12 4 2.5 20h19zM12 10v4.5M12 17.3h.01"],
  phone: ["M8 3h8a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 16 21H8a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 8 3zM11 18h2", "M3 9v6M21 9v6"],
  search: ["M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5 20 20"],
};

/** Decorative by default: the button or text around it carries the name for screen readers. */
export default function Icon({ name, size = 20, color, strokeWidth = 1.8 }) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color || colors.text}
      strokeWidth={name === "more" ? 2.8 : strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {(P[name] || []).map((d) => (
        <Path key={d} d={d} />
      ))}
    </Svg>
  );
}
