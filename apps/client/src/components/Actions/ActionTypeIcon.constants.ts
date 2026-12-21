import type { ActionType } from '@OpsiMate/shared';

// Brand logos for action types, served from public/images/logos. HTTP has no brand logo
// and falls back to a generic globe icon.
export const ACTION_LOGO_SRC: Partial<Record<ActionType, string>> = {
	slack: '/images/logos/slack.svg',
	teams: '/images/logos/teams.svg',
	jira: '/images/logos/jira.svg',
};
