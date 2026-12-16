import { cn } from '@/lib/utils';
import { containsFlag, flagUrlFor, splitFlags } from './TextWithFlags.utils';

// Flag emoji are two "regional indicator" characters (🇮🇱 = U+1F1EE U+1F1F1) that the
// font turns into a flag — on macOS, iOS and Android. Windows' emoji font ships no
// country flags, so there the pair renders as two boxed letters. Any text that may carry
// a flag (tag values set by enrichments, facet labels, group headers) goes through this
// component, which draws the flag itself from a bundled SVG so every OS shows the same
// thing. Text without flags is returned untouched.

interface TextWithFlagsProps {
	text: string;
	className?: string;
}

// The text with every flag emoji drawn as an inline SVG the height of the surrounding
// text. Flags are 3:2, so the width is fixed too: the cell does not shift when a flag
// seen for the first time finishes loading. A pair with no flag for it (an unassigned
// code) stays as the emoji. The alt text is the country code: on Windows — the platform
// this exists for — screen readers would otherwise spell the emoji out letter by letter.
export const TextWithFlags = ({ text, className }: TextWithFlagsProps) => {
	if (!containsFlag(text)) return <>{text}</>;
	return (
		<>
			{splitFlags(text).map((segment, index) => {
				if (segment.type === 'text') return <span key={index}>{segment.text}</span>;
				const url = flagUrlFor(segment.code);
				if (!url) return <span key={index}>{segment.emoji}</span>;
				return (
					<img
						key={index}
						src={url}
						alt={segment.code}
						title={segment.code}
						className={cn('inline-block h-[1em] w-[1.5em] align-[-0.125em] rounded-[1px]', className)}
						draggable={false}
					/>
				);
			})}
		</>
	);
};
