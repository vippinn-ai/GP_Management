import type { Role, User } from "../types";

type Membership = { user_id: string; role: Role; active: boolean };

export function venueStaff(profiles: User[], memberships: Membership[]): User[] {
  const roles = new Map(memberships.map(row => [row.user_id, row]));
  return profiles.flatMap(profile => {
    const member = roles.get(profile.id);
    if (!member) return [];
    return [{
      ...profile, role: member.role, active: member.active && profile.active,
      tabPermissions: member.role === profile.role ? profile.tabPermissions : undefined
    }];
  });
}
