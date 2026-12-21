import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { FilterFacet } from '@/components/shared/FilterPanel';
import { useFilterPanel } from '@/components/shared/hooks/useFilterPanel';

const makeFacets = (prefix: string, count: number): FilterFacet[] =>
	Array.from({ length: count }, (_, index) => ({ value: `${prefix}-${index + 1}`, count: 1 }));

const values = (facets: FilterFacet[]): string[] => facets.map((facet) => facet.value);

afterEach(cleanup);

describe('useFilterPanel', () => {
	test('initially shows at most 6 facet values per field', () => {
		const { result } = renderHook(() => useFilterPanel());
		const facets = makeFacets('host', 10);

		const view = result.current.getFilteredAndLimitedFacets('host', facets);

		expect(values(view.filteredAndLimitedFacets)).toEqual(values(facets.slice(0, 6)));
		expect(view.hasMore).toBe(true);
		expect(view.remaining).toBe(4);
	});

	test('reports no more values when a field has 6 or fewer', () => {
		const { result } = renderHook(() => useFilterPanel());
		const facets = makeFacets('host', 6);

		const view = result.current.getFilteredAndLimitedFacets('host', facets);

		expect(view.filteredAndLimitedFacets).toHaveLength(6);
		expect(view.hasMore).toBe(false);
		expect(view.remaining).toBe(0);
	});

	test('handleLoadMore reveals 5 more values at a time', () => {
		const { result } = renderHook(() => useFilterPanel());
		const facets = makeFacets('host', 20);

		act(() => result.current.handleLoadMore('host'));
		let view = result.current.getFilteredAndLimitedFacets('host', facets);
		expect(view.filteredAndLimitedFacets).toHaveLength(11);
		expect(view.hasMore).toBe(true);
		expect(view.remaining).toBe(9);

		act(() => result.current.handleLoadMore('host'));
		view = result.current.getFilteredAndLimitedFacets('host', facets);
		expect(view.filteredAndLimitedFacets).toHaveLength(16);
		expect(view.remaining).toBe(4);

		act(() => result.current.handleLoadMore('host'));
		view = result.current.getFilteredAndLimitedFacets('host', facets);
		expect(view.filteredAndLimitedFacets).toHaveLength(20);
		expect(view.hasMore).toBe(false);
	});

	test('fields are independent of each other', () => {
		const { result } = renderHook(() => useFilterPanel());
		const hosts = makeFacets('host', 12);
		const services = makeFacets('service', 12);

		act(() => result.current.handleLoadMore('host'));

		const hostView = result.current.getFilteredAndLimitedFacets('host', hosts);
		expect(hostView.filteredAndLimitedFacets).toHaveLength(11);

		const serviceView = result.current.getFilteredAndLimitedFacets('service', services);
		expect(values(serviceView.filteredAndLimitedFacets)).toEqual(values(services.slice(0, 6)));
	});
});
