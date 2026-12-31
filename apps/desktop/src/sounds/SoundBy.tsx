import { useOpenLink } from "../hooks/useOpenLink";

/** Who made a GameBanana sound, and the way to its page. */
export function SoundBy({
  id,
  author,
  open,
}: {
  id: number;
  author: string;
  open: (url: string) => Promise<void>;
}) {
  const openLink = useOpenLink(open);
  return (
    <button
      type="button"
      className="sound-by"
      title="Open on GameBanana"
      onClick={(event) => {
        event.stopPropagation();
        void openLink(`https://gamebanana.com/sounds/${id}`);
      }}
    >
      {author}
    </button>
  );
}
