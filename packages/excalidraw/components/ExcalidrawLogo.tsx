import "./ExcalidrawLogo.scss";

import { MARK } from "./brandMark";

// The self-hosted app's mark (see brandMark.ts), in the theme's colors.
const LogoIcon = () => (
  <svg
    viewBox={MARK.glyphBox}
    xmlns="http://www.w3.org/2000/svg"
    className="ExcalidrawLogo-icon"
    aria-hidden="true"
  >
    <rect
      x={MARK.frame.x}
      y={MARK.frame.y}
      width={MARK.frame.size}
      height={MARK.frame.size}
      fill="none"
      stroke="var(--color-logo-frame)"
      strokeWidth={MARK.frame.width}
    />
    <path
      d={MARK.stroke}
      fill="none"
      stroke="var(--color-logo-accent)"
      strokeWidth={MARK.strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <g fill="var(--color-logo-ink)">
      {MARK.handles.map(([x, y]) => (
        <rect
          key={`${x},${y}`}
          x={x}
          y={y}
          width={MARK.handleSize}
          height={MARK.handleSize}
        />
      ))}
    </g>
  </svg>
);

const LogoText = () => <span className="ExcalidrawLogo-text">excalidraw</span>;

type LogoSize = "xs" | "small" | "normal" | "large" | "custom";

interface LogoProps {
  size?: LogoSize;
  withText?: boolean;
  style?: React.CSSProperties;
  /**
   * If true, the logo will not be wrapped in a Link component.
   * The link prop will be ignored as well.
   * It will merely be a plain div.
   */
  isNotLink?: boolean;
}

export const ExcalidrawLogo = ({
  style,
  size = "small",
  withText,
}: LogoProps) => {
  return (
    <div className={`ExcalidrawLogo is-${size}`} style={style}>
      <LogoIcon />
      {withText && <LogoText />}
    </div>
  );
};
