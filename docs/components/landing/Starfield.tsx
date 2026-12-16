type StarfieldProps = {
  className?: string;
};

const STARFIELD_LAYERS = [
  { key: "base", className: "landing-starfield-base" },
  { key: "twinkle-a", className: "landing-starfield-twinkle landing-starfield-twinkle--a" },
  { key: "twinkle-b", className: "landing-starfield-twinkle landing-starfield-twinkle--b" },
] as const;



export function Starfield({ className = "" }: StarfieldProps) {
  return (
    <div aria-hidden="true" className={`landing-starfield landing-starfield--page ${className}`.trim()}>
      <div className="landing-starfield-drift">
        {STARFIELD_LAYERS.map((layer) => (
          <div className={`landing-starfield-layer ${layer.className}`} key={layer.key} />
        ))}
      </div>
    </div>
  );
}
