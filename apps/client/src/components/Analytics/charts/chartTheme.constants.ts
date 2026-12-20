// Shared recharts dressing: the tooltip reads from CSS variables so it follows the
// theme; axes stay muted so the data carries the contrast.
export const tooltipStyle = {
	backgroundColor: 'hsl(var(--popover))',
	border: '1px solid hsl(var(--border))',
	borderRadius: '8px',
	color: 'hsl(var(--popover-foreground))',
	fontSize: '12px',
};
export const axisTick = { fontSize: 11, fill: 'hsl(var(--muted-foreground))' };
