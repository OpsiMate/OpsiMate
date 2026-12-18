import { useState } from 'react';
import { FilterFacets } from '../FilterPanel';

const INITIAL_DISPLAY_LIMIT = 6;
const LOAD_MORE_INCREMENT = 5;

export const useFilterPanel = () => {
	const [displayCounts, setDisplayCounts] = useState<Record<string, number>>({});

	const getFilteredAndLimitedFacets = (field: string, fieldFacets: FilterFacets[string]) => {
		const currentDisplayCount = displayCounts[field] || INITIAL_DISPLAY_LIMIT;
		const filteredAndLimitedFacets = fieldFacets.slice(0, currentDisplayCount);
		const hasMore = fieldFacets.length > currentDisplayCount;
		const remaining = fieldFacets.length - currentDisplayCount;

		return {
			filteredAndLimitedFacets,
			hasMore,
			remaining,
		};
	};

	const handleLoadMore = (field: string) => {
		const currentCount = displayCounts[field] || INITIAL_DISPLAY_LIMIT;
		setDisplayCounts({
			...displayCounts,
			[field]: currentCount + LOAD_MORE_INCREMENT,
		});
	};

	return {
		getFilteredAndLimitedFacets,
		handleLoadMore,
	};
};
