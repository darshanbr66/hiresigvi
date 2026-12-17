import { ZodiMascot } from "./ZodiMascot";

/** The still, decorative head of Zodi the robot that sits beside each of its
 * messages — the `head` variant of `ZodiMascot`, never the full launcher robot.
 * Still on purpose: a long conversation stays cheap to render. */
export function SigviAvatar({ size = 24 }: { size?: number }) {
  return (
    <span className="sigvi-avatar">
      <ZodiMascot size={size} variant="head" />
    </span>
  );
}
