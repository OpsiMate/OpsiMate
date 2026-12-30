import { AlertRedState } from '@OpsiMate/shared';
import { useEffect } from 'react';
import { applyRedStateChrome, clearRedStateChrome } from './redState.utils';

// Keeps the browser tab in step with the red state: prefix and red favicon while
// active, the originals back once it ends (or the layout unmounts).
export const useRedStateChrome = (state: AlertRedState | undefined): void => {
	const active = state?.active ?? false;
	const count = state?.count ?? 0;
	useEffect(() => {
		if (active) applyRedStateChrome({ active, count, alerts: [], since: null });
		else clearRedStateChrome();
	}, [active, count]);
	useEffect(() => () => clearRedStateChrome(), []);
};
