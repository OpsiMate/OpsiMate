import { Action, Alert, criteriaMatchesAlert } from '@OpsiMate/shared';

// An action is offered on an alert when the shared matcher says so (see
// criteriaMatchesAlert in @OpsiMate/shared): name substrings OR together, label groups
// OR together, and the two AND. Unlike mute policies and enrichments, an action with NO
// criteria is offered everywhere — that is the "applies to all alerts" case.
export const actionMatchesAlert = (action: Action, alert: Alert): boolean =>
	criteriaMatchesAlert(action, alert, { emptyCriteriaMatches: true });
