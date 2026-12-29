import { memo } from "react";
import { iconUnit } from "./primitives";

type P = { size?: number };

/**
 * Every icon is drawn by hand on a small grid and shown at one pixel size
 * across the app (see `iconUnit`), the way Aseprite draws its own UI: every
 * pixel is the same square block in currentColor, whatever the icon.
 * `size` only matters past 24px, where icons double up for big slots.
 */
function Px({ grid, size = 16 }: { grid: string[]; size?: number }) {
  const u = iconUnit(size);
  const d = pathOf(grid);
  const w = grid[0].length;
  const h = grid.length;
  return (
    <svg width={w * u} height={h * u} viewBox={`0 0 ${w} ${h}`} fill="currentColor" shapeRendering="crispEdges" className="shrink-0" aria-hidden>
      <path d={d} />
    </svg>
  );
}
/** A grid's pixels as one SVG path, worked out once per icon. */
const paths = new WeakMap<string[], string>();
function pathOf(grid: string[]) {
  let d = paths.get(grid);
  if (d === undefined) {
    d = "";
    grid.forEach((row, y) => {
      let run = -1;
      for (let x = 0; x <= row.length; x++) {
        const on = row[x] === "#";
        if (on && run < 0) run = x;
        if (!on && run >= 0) {
          d += `M${run} ${y}h${x - run}v1h${run - x}z`;
          run = -1;
        }
      }
    });
    paths.set(grid, d);
  }
  return d;
}
// Memoized: icons sit in rows that re-render on every slider step, and never change themselves.
const px = (grid: string[]) => memo((p: P) => <Px grid={grid} size={p.size} />);

/** A frame with both side columns: shows or hides the editor's panels. */
export const PanelsIcon = px(["########", "#.#..#.#", "#.#..#.#", "#.#..#.#", "#.#..#.#", "#.#..#.#", "#.#..#.#", "########"]);
/** Two boxes joined by a wire: the nodes panel. */
export const NodesIcon = px(["###.....", "#.#####.", "###...#.", "......#.", "......#.", ".....###", ".....#.#", ".....###"]);
export const PanelLeftIcon = px(["#######", "#.#...#", "###...#", "#.#...#", "###...#", "#.#...#", "#######"]);
export const PanelRightIcon = px(["#######", "#...#.#", "#...###", "#...#.#", "#...###", "#...#.#", "#######"]);
// Shifted right on its grid: the arrow's weight sits on its left edge, so this centres it by eye.
export const CursorIcon = px(["..#.....", "..##....", "..###...", "..####..", "..#####.", "..###...", "..#.##..", ".....#.."]);
export const BrushIcon = px(["......##", ".....##.", "....##..", "...##...", "..##....", ".#.#....", "####....", "###....."]);
export const EraserIcon = px(["....##..", "...#..#.", "..#..###", ".#..###.", "#..###..", ".####...", "..##....", ".....###"]);
export const WandIcon = px([".....#..", ".....#..", "...##.##", ".....#..", "..##.#..", ".##.....", "##......", "#......."]);
export const LassoIcon = px(["..####..", ".#....#.", "#......#", "#......#", ".#....#.", "..####..", ".#......", ".###...."]);
export const RectIcon = px(["##.##.##", "#......#", "........", "#......#", "#......#", "........", "#......#", "##.##.##"]);
export const HandIcon = px(["..##....", "..#.##..", "..#.#.#.", ".##.#.##", "#.#....#", "#......#", ".#.....#", "..#####."]);
export const PickerIcon = px([".....##.", "....####", "...###..", "..#.#...", ".#.#....", "#.#.....", "##......", "#......."]);
export const PlayIcon = px(["..#.....", "..##....", "..###...", "..####..", "..####..", "..###...", "..##....", "..#....."]);
export const PauseIcon = px(["........", ".##..##.", ".##..##.", ".##..##.", ".##..##.", ".##..##.", ".##..##.", "........"]);
export const StepBackIcon = px([".#....#.", ".#...##.", ".#..###.", ".#.####.", ".#.####.", ".#..###.", ".#...##.", ".#....#."]);
export const StepFwdIcon = px([".#....#.", ".##...#.", ".###..#.", ".####.#.", ".####.#.", ".###..#.", ".##...#.", ".#....#."]);
export const EyeIcon = px(["........", "..####..", ".#....#.", "#..##..#", "#..##..#", ".#....#.", "..####..", "........"]);
export const EyeOffIcon = px(["#.......", ".#####..", ".##...#.", "#..#...#", "#...#..#", ".#...##.", "..####..", ".......#"]);
export const UndoIcon = px(["..#.....", ".##.....", "#######.", ".##....#", "..#....#", ".......#", "...####.", "........"]);
export const RedoIcon = px([".....#..", ".....##.", ".#######", "#....##.", "#....#..", "#.......", ".####...", "........"]);
export const PlusIcon = px([".......", "...#...", "...#...", ".#####.", "...#...", "...#...", "......."]);
export const MinusIcon = px([".......", ".......", ".......", ".#####.", ".......", ".......", "......."]);
export const TrashIcon = px(["..####..", "########", ".#....#.", ".#.##.#.", ".#.##.#.", ".#.##.#.", ".#....#.", "..####.."]);
export const CopyIcon = px(["####....", "#..#....", "#.#####.", "###...#.", "..#...#.", "..#...#.", "..#####.", "........"]);
export const DiceIcon = px(["#######.", "#.....#.", "#.#...#.", "#..#..#.", "#...#.#.", "#.....#.", "#######.", "........"]);
export const ChevronIcon = px([".......", ".......", ".#...#.", "..#.#..", "...#...", ".......", "......."]);
export const UpIcon = px(["...#....", "..###...", ".#.#.#..", "...#....", "...#....", "...#....", "...#....", "........"]);
export const DownIcon = px(["...#....", "...#....", "...#....", "...#....", ".#.#.#..", "..###...", "...#....", "........"]);
export const HelpIcon = px([".######.", "#..##..#", "#.#..#.#", "#....#.#", "#...#..#", "#......#", "#...#..#", ".######."]);
export const SettingsIcon = px([".##.....", "########", ".##.....", "........", ".....##.", "########", ".....##.", "........"]);
export const DownloadIcon = px(["...#....", "...#....", "...#....", ".#####..", "..###...", "...#....", "........", "#######."]);
export const FolderIcon = px(["........", "###.....", "#..####.", "#......#", "#......#", "#......#", "########", "........"]);
export const SaveIcon = px(["#######.", "#.#..#.#", "#.####.#", "#......#", "#.####.#", "#.#..#.#", "#.#..#.#", "########"]);
export const CompareIcon = px(["#######", "#..#.##", "#..##.#", "#..#.##", "#..##.#", "#..#.##", "#######"]);
export const MaskIcon = px(["########", "#......#", "#......#", "#.##...#", "###.##.#", "#.....##", "#......#", "########"]);
export const CutIcon = px([".#....#.", ".#....#.", "..#..#..", "..#..#..", "...##...", "###..###", "#..##..#", ".##..##."]);
export const PiecesIcon = px(["###.####", "###.####", "###.####", "........", "####.###", "####.###", "####.###", "........"]);
export const CheckIcon = px(["........", "......#.", ".....#..", "#...#...", ".#.#....", "..#.....", "........", "........"]);
export const AlertIcon = px(["...#....", "..#.#...", "..###...", ".#.#.#..", ".#...#..", "#..#..#.", "#######.", "........"]);
export const CloseIcon = px([".......", ".#...#.", "..#.#..", "...#...", "..#.#..", ".#...#.", "......."]);
export const PreviewIcon = px(["########", "#......#", "#......#", "#......#", "#...####", "#...####", "#...####", "########"]);
export const FitIcon = px(["##....##", "#......#", "........", "........", "........", "........", "#......#", "##....##"]);
export const GrowIcon = px(["#.#.#.#.", "........", "#.###.#.", "..#.#...", "#.###.#.", "........", "#.#.#.#.", "........"]);
export const ShrinkIcon = px(["#######.", "#.....#.", "#.#.#.#.", "#.....#.", "#.#.#.#.", "#.....#.", "#######.", "........"]);
export const ResetIcon = px(["#.###...", "##...#..", "###...#.", "......#.", "#.....#.", ".#...#..", "..###...", "........"]);
export const DotsIcon = px(["........", "........", "........", "##.##.##", "##.##.##", "........", "........", "........"]);
export const ClipboardIcon = px(["..###...", "##...##.", "#######.", "#.....#.", "#.....#.", "#.....#.", "#######.", "........"]);
export const SoloIcon = px(["..####..", ".#....#.", "#......#", "#..##..#", "#..##..#", "#......#", ".#....#.", "..####.."]);
export const MotionIcon = px(["........", "........", ".#...#..", "#.#.#.#.", "...#...#", "........", "........", "........"]);
export const MergeIcon = px(["...#....", ".##.##..", "#.....#.", ".##.##..", "#..#..#.", ".##.##..", "...#....", "........"]);
/** GitHub's mark: the cat cut out of a disc, with eyes. */
export const GitHubIcon = px(["..########..", ".##########.", "##..####..##", "##........##", "#..........#", "#..........#", "#..#....#..#", "#..#....#..#", "##........##", "#####..#####", ".##.....###.", "..##....##.."]);
export const HeartIcon = px(["........", ".##..##.", "########", "########", ".######.", "..####..", "...##...", "........"]);
export const StackIcon = px(["..#####.", "..#...#.", "#####.#.", "#...#.#.", "#...###.", "#...#...", "#####...", "........"]);
/** A socket's built-in taken out into a node of its own (the arrow leaves the box). */
export const UnfoldIcon = px(["........", "...####.", "...#..#.", "####..#.", "...#..#.", "...####.", "........", "........"]);
/** Nodes tidied into columns. */
export const TidyIcon = px(["##..###.", "........", "##..###.", "....###.", "##......", "........", "##..###.", "........"]);
/** A film frame: a layer animated by hand. */
export const FramesIcon = px(["#.#.#.#", "#######", "#.....#", "#.....#", "#.....#", "#######", "#.#.#.#"]);
export const ArrowRightIcon = px(["........", "....#...", ".....#..", "#######.", ".....#..", "....#...", "........", "........"]);
export const ArrowDownIcon = px(["...#....", "...#....", "...#....", "...#....", ".#.#.#..", "..###...", "...#....", "........"]);
