import { Slider } from "@base-ui/react/slider";
import { SPEAKING_RATE } from "@bigbud/shared/voiceReadback";
import { useRef, useState } from "react";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { runVoiceCommand } from "./voiceCommands";

interface Props {
  rate: number;
  disabled?: boolean;
  job?: string;
}

export function SpeakingRateSlider({ rate, disabled, job }: Props) {
  const [draft, setDraft] = useState<number | null>(null);
  const [pending, setPending] = useState<number | null>(null);
  const latest = useRef(0);
  const value = draft ?? pending ?? rate;
  return (
    <Slider.Root
      {...SPEAKING_RATE}
      largeStep={0.5}
      value={value}
      disabled={disabled}
      onValueChange={setDraft}
      onValueCommitted={(next) => {
        setDraft(null);
        if (next === (pending ?? rate)) return;
        const revision = ++latest.current;
        setPending(next);
        void runVoiceCommand(
          job
            ? { type: "readback-rate", job, rate: next }
            : { type: "readback-configure", preferences: { rate: next } },
        ).finally(() => {
          // Desktop publishes the saved preference before acknowledging the command.
          // A delayed response must not roll back a newer keyboard or pointer edit.
          if (latest.current === revision) setPending(null);
        });
      }}
      className="flex w-full min-w-0 flex-col items-center data-disabled:opacity-50"
    >
      <span aria-hidden className="text-sm font-medium tabular-nums">
        {value}×
      </span>
      <Slider.Control
        data-speaking-rate-track=""
        className="flex h-8 w-full touch-none items-center select-none"
      >
        <Slider.Track className="relative h-1.5 w-full rounded-full bg-muted-foreground/20">
          <Slider.Indicator className="h-full rounded-full bg-(--info)" />
          <Slider.Thumb
            getAriaLabel={() => "Speaking rate"}
            getAriaValueText={(_, speed) => `${speed}×`}
            className="size-4 rounded-full border-2 border-background bg-(--info) shadow-sm focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background"
          />
        </Slider.Track>
      </Slider.Control>
    </Slider.Root>
  );
}

export function SpeakingRatePopover({ rate, job }: { rate: number; job: string }) {
  return (
    <Popover>
      <PopoverTrigger
        type="button"
        aria-label={`Speaking rate: ${rate}×`}
        className="h-8 shrink-0 cursor-pointer rounded-md px-1 text-xs font-medium text-white/85 tabular-nums hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-white data-popup-open:bg-white/10"
      >
        {rate}×
      </PopoverTrigger>
      <PopoverPopup
        side="top"
        align="end"
        sideOffset={10}
        className="w-60 max-w-[calc(100vw-2rem)]"
        data-composer-voice-control
        data-escape-layer="true"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <PopoverTitle className="text-sm font-medium">Speaking rate</PopoverTitle>
        <SpeakingRateSlider rate={rate} job={job} />
        <p className="text-xs text-muted-foreground">Changes apply from the next phrase.</p>
      </PopoverPopup>
    </Popover>
  );
}
