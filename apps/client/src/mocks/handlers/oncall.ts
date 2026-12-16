import { OncallTeam } from '@OpsiMate/shared';
import { http, HttpResponse } from 'msw';
import { OncallTeamState, playgroundState, randomId } from '../state';
import { API_BASE, nowIso, DAY } from './shared';

interface OncallTeamBody {
	name?: string;
	rotationIntervalDays?: number | null;
}

interface CreateOncallTeamBody extends OncallTeamBody {
	name: string;
}

interface UpdateOncallMembersBody {
	userIds: (string | number)[];
}

const toOncallTeam = (team: OncallTeamState): OncallTeam => {
	const interval = team.rotationIntervalDays ?? 0;
	const count = team.userIds.length;
	let shift = 0;
	let nextRotationAt: string | null = null;
	if (interval > 0 && count > 0) {
		const anchorMs = new Date(team.rotationAnchor).getTime();
		const elapsed = Math.max(0, Date.now() - anchorMs);
		const periods = Math.floor(elapsed / (interval * DAY));
		shift = periods % count;
		nextRotationAt = new Date(anchorMs + (periods + 1) * interval * DAY).toISOString();
	}
	const members = team.userIds.map((userId, position) => {
		const user = playgroundState.users.find((u) => u.id === userId);
		return {
			userId,
			fullName: user?.fullName ?? `user #${userId}`,
			username: user?.username ?? `user${userId}`,
			email: user?.email ?? null,
			phoneNumber: user?.phoneNumber ?? null,
			priority: ((position - shift + count) % count) + 1,
		};
	});
	members.sort((a, b) => a.priority - b.priority);
	return {
		id: team.id,
		name: team.name,
		rotationIntervalDays: team.rotationIntervalDays,
		rotationAnchor: team.rotationAnchor,
		members,
		nextRotationAt,
	};
};

export const oncallHandlers = [
	// ==================== ON-CALL ====================
	http.get(`${API_BASE}/oncall/teams`, () => {
		return HttpResponse.json({
			success: true,
			data: { teams: playgroundState.oncallTeams.map(toOncallTeam) },
		});
	}),

	http.post(`${API_BASE}/oncall/teams`, async ({ request }) => {
		const body = (await request.json()) as CreateOncallTeamBody;
		if (playgroundState.oncallTeams.some((t) => t.name.toLowerCase() === body.name.toLowerCase())) {
			return HttpResponse.json(
				{ success: false, error: `A team named "${body.name}" already exists` },
				{ status: 409 }
			);
		}
		const team: OncallTeamState = {
			id: randomId(),
			name: body.name,
			rotationIntervalDays: body.rotationIntervalDays || null,
			rotationAnchor: nowIso(),
			userIds: [],
		};
		playgroundState.oncallTeams.push(team);
		return HttpResponse.json({ success: true, data: { team: toOncallTeam(team) } }, { status: 201 });
	}),

	http.patch(`${API_BASE}/oncall/teams/:teamId`, async ({ params, request }) => {
		const team = playgroundState.oncallTeams.find((t) => t.id === Number(params.teamId));
		if (!team) {
			return HttpResponse.json({ success: false, error: 'Team not found' }, { status: 404 });
		}
		const body = (await request.json()) as OncallTeamBody;
		if (
			body.name !== undefined &&
			playgroundState.oncallTeams.some(
				(t) => t.id !== team.id && t.name.toLowerCase() === body.name!.toLowerCase()
			)
		) {
			return HttpResponse.json(
				{ success: false, error: `A team named "${body.name}" already exists` },
				{ status: 409 }
			);
		}
		if (body.name !== undefined) team.name = body.name;
		if (body.rotationIntervalDays !== undefined) {
			team.rotationIntervalDays = body.rotationIntervalDays || null;
			team.rotationAnchor = nowIso();
		}
		return HttpResponse.json({ success: true, data: { team: toOncallTeam(team) } });
	}),

	http.delete(`${API_BASE}/oncall/teams/:teamId`, ({ params }) => {
		playgroundState.oncallTeams = playgroundState.oncallTeams.filter((t) => t.id !== Number(params.teamId));
		return HttpResponse.json({ success: true, message: 'Team deleted' });
	}),

	http.put(`${API_BASE}/oncall/teams/:teamId/members`, async ({ params, request }) => {
		const team = playgroundState.oncallTeams.find((t) => t.id === Number(params.teamId));
		if (!team) {
			return HttpResponse.json({ success: false, error: 'Team not found' }, { status: 404 });
		}
		const body = (await request.json()) as UpdateOncallMembersBody;
		team.userIds = body.userIds.map(String);
		team.rotationAnchor = nowIso();
		return HttpResponse.json({ success: true, data: { team: toOncallTeam(team) } });
	}),
];
