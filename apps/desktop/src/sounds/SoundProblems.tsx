import type { ContentIndex, HitsoundKind, HitsoundRecord } from "../lib/bridge";
import { PageLine } from "../scene/panel/Page";

const MEMBERS: [HitsoundKind, string][] = [
  ["hit", "sound/ui/hitsound.wav"],
  ["kill", "sound/ui/killsound.wav"],
];

/** What may keep TF2 from playing the sounds of the page. */
export function SoundProblems({
  record,
  sources,
  sourcesError,
  onOpenModsPack,
}: {
  record: HitsoundRecord | null;
  sources: ContentIndex | null;
  sourcesError: string | null;
  onOpenModsPack?: (pack: string) => void;
}) {
  const unread = new Set([...(sources?.incomplete ?? []), ...(sourcesError ? [sourcesError] : [])]);
  return (
    <>
      {record?.sourceChanged ? (
        <PageLine problem testId="sounds-source-changed">
          A sound file was changed outside execs. Pick both sounds again.
        </PageLine>
      ) : null}
      {MEMBERS.flatMap(([kind, member]) =>
        (sources?.hits[member] ?? []).map((source) => (
          <PageLine
            key={`${source.pack}:${source.member}:${source.kind}`}
            problem
            testId={`sounds-conflict-${kind}`}
            actions={
              onOpenModsPack ? (
                <button
                  type="button"
                  className="panel-link"
                  onClick={() => onOpenModsPack(source.pack)}
                >
                  Show in Mods
                </button>
              ) : null
            }
          >
            <b>{source.pack}</b> has its own {kind} sound, so TF2 may play that one.
          </PageLine>
        )),
      )}
      {[...unread].map((problem) => (
        <PageLine key={problem} problem testId="sounds-source-incomplete">
          Some packs couldn't be checked: {problem}
        </PageLine>
      ))}
    </>
  );
}
