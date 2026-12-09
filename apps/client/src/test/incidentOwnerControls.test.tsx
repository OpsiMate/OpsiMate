import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { IncidentSummary } from '@OpsiMate/shared';
import { IncidentRow } from '@/components/Alerts/AlertsTable/IncidentRow';
import { IncidentDialog } from '@/components/Alerts/IncidentDialog';
import { IncidentPanel } from '@/components/Alerts/IncidentPanel';

const mutate = vi.fn();

vi.mock('@/hooks/queries/incidents', () => ({
	useSetIncidentOwner: () => ({ mutate, isPending: false }),
}));

vi.mock('@/hooks/queries/users', () => ({
	useUsers: () => ({ data: [{ id: '1', fullName: 'Alice' }], isLoading: false }),
}));

vi.mock('@/components/Alerts/IncidentPanel/IncidentMergedHistory', () => ({ IncidentMergedHistory: () => null }));

interface MockPersonPickerProps {
	label?: string;
	selectedUserId: string | null;
	onSelect: (ownerId: string | null) => void;
}

vi.mock('@/components/PersonPicker', () => ({
	PersonPicker: ({ label, selectedUserId, onSelect }: MockPersonPickerProps) => (
		<div>
			<button type="button" aria-label={label}>
				{selectedUserId ?? 'Unassigned'}
			</button>
			<button type="button" onClick={() => onSelect('2')}>
				Pick Bob
			</button>
			<button type="button" onClick={() => onSelect(null)}>
				Clear owner
			</button>
		</div>
	),
}));

const incident: IncidentSummary = {
	id: 1,
	name: 'Database failure',
	description: 'Database unavailable',
	createdBy: 1,
	ownerId: 1,
	ownerName: 'Alice',
	createdAt: '2026-11-02T09:00:00.000Z',
	updatedAt: '2026-11-02T09:00:00.000Z',
	alertCount: 1,
	firingCount: 1,
	silencedCount: 0,
	resolvedCount: 0,
	worstSeverity: null,
	earliestStartsAt: null,
	latestUpdatedAt: null,
	alertIds: ['a1'],
};

beforeEach(() => mutate.mockReset());

describe('incident owner controls', () => {
	const selections = [
		{ button: 'Pick Bob', ownerId: '2' },
		{ button: 'Clear owner', ownerId: null },
	];

	test.each(selections)('folder row applies $button without expanding', ({ button, ownerId }) => {
		const onToggle = vi.fn();
		render(<IncidentRow incident={incident} shownCount={1} isExpanded={false} onToggle={onToggle} />);

		expect(screen.getByRole('button', { name: 'Incident owner for Database failure' })).toBeInTheDocument();
		fireEvent.click(screen.getByRole('button', { name: button }));
		expect(mutate).toHaveBeenCalledWith({ id: 1, ownerId }, expect.anything());
		expect(onToggle).not.toHaveBeenCalled();
	});

	test.each(selections)('edit dialog applies $button only on Save', ({ button, ownerId }) => {
		const onSubmit = vi.fn();
		render(<IncidentDialog target={{ incident }} onOpenChange={vi.fn()} onSubmit={onSubmit} />);

		fireEvent.click(screen.getByRole('button', { name: button }));
		expect(onSubmit).not.toHaveBeenCalled();
		expect(mutate).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(onSubmit).toHaveBeenCalledWith({
			kind: 'edit',
			name: incident.name,
			description: incident.description,
			ownerId,
		});
	});

	test('incident panel displays the creator separately and changes the owner', () => {
		render(
			<IncidentPanel
				incident={{ ...incident, ownerId: null, ownerName: null }}
				alertsById={new Map()}
				onClose={vi.fn()}
				onOpenAlert={vi.fn()}
				onEdit={vi.fn()}
				onUngroup={vi.fn()}
			/>
		);

		expect(screen.getByText('Created by: Alice')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Incident owner for Database failure' })).toBeInTheDocument();
		fireEvent.click(screen.getByRole('button', { name: 'Pick Bob' }));
		expect(mutate).toHaveBeenCalledWith({ id: 1, ownerId: '2' }, expect.anything());
	});
});
