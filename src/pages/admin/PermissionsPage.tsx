import { useMemo, useState } from "react";
import { useTitle } from "../../lib/hooks";
import { Card, PageHead, Segmented } from "../../components/ui";

type Role = "customer" | "it" | "admin";

const ROLES: { value: Role; label: string; description: string }[] = [
  {
    value: "customer",
    label: "Customer",
    description: "Open requests, follow updates, and confirm when support is resolved.",
  },
  {
    value: "it",
    label: "IT support",
    description: "Work assigned requests, collaborate with the team, and track personal performance.",
  },
  {
    value: "admin",
    label: "Admin",
    description: "Full operational access across requests, accounts, automation, and reporting.",
  },
];

type Permission = {
  label: string;
  allowed: Record<Role, boolean>;
};

const PERMISSIONS: Permission[] = [
  {
    label: "Create support requests",
    allowed: { customer: true, it: false, admin: true },
  },
  {
    label: "View own or assigned requests",
    allowed: { customer: true, it: true, admin: true },
  },
  {
    label: "View all requests",
    allowed: { customer: false, it: false, admin: true },
  },
  {
    label: "Reply in request chat",
    allowed: { customer: true, it: true, admin: true },
  },
  {
    label: "Change request status",
    allowed: { customer: true, it: true, admin: true },
  },
  {
    label: "Approve or reopen resolved requests",
    allowed: { customer: true, it: false, admin: false },
  },
  {
    label: "Reassign requests",
    allowed: { customer: false, it: false, admin: true },
  },
  {
    label: "Request a co-helper",
    allowed: { customer: false, it: true, admin: false },
  },
  {
    label: "Send internal notes",
    allowed: { customer: false, it: true, admin: true },
  },
  {
    label: "Use saved replies",
    allowed: { customer: false, it: true, admin: true },
  },
  {
    label: "Request admin help",
    allowed: { customer: false, it: true, admin: false },
  },
  {
    label: "Run remote support sessions",
    allowed: { customer: false, it: true, admin: true },
  },
  {
    label: "View dashboard and reports",
    allowed: { customer: false, it: true, admin: true },
  },
  {
    label: "Manage customer accounts",
    allowed: { customer: false, it: false, admin: true },
  },
  {
    label: "Manage IT staff accounts",
    allowed: { customer: false, it: false, admin: true },
  },
  {
    label: "Configure automation and knowledge",
    allowed: { customer: false, it: false, admin: true },
  },
  {
    label: "Rate completed support",
    allowed: { customer: true, it: false, admin: false },
  },
];

export default function PermissionsPage() {
  useTitle("Roles and permissions");
  const [role, setRole] = useState<Role>("customer");

  const currentRole = ROLES.find((item) => item.value === role) ?? ROLES[0];
  const granted = useMemo(
    () => PERMISSIONS.filter((permission) => permission.allowed[role]).length,
    [role],
  );
  const allGranted = granted === PERMISSIONS.length;

  return (
    <>
      <PageHead
        eyebrow="Admin monitoring"
        title="Roles & permissions"
        description="A clear view of what each role can do across SupportIQ."
      />

      <Card className="permissions-card">
        <div className="permissions-toolbar">
          <div className="permissions-role-picker">
            <p className="label">Role</p>
            <Segmented
              value={role}
              options={ROLES.map((item) => ({
                value: item.value,
                label: item.label,
                count: PERMISSIONS.filter((permission) => permission.allowed[item.value]).length,
              }))}
              onChange={setRole}
              ariaLabel="Choose a role to view permissions"
            />
          </div>
          <p className="permissions-role-description">{currentRole.description}</p>
        </div>

        <div className="permissions-panel">
          <div className="permissions-panel-head">
            <div>
              <h2 className="permissions-title">User privileges</h2>
              <p className="permissions-sub">
                {granted} of {PERMISSIONS.length} privileges granted to {currentRole.label.toLowerCase()}.
              </p>
            </div>
            <label className="permissions-check-all">
              <span>Check all</span>
              <input
                type="checkbox"
                checked={allGranted}
                readOnly
                disabled
                aria-label={`${allGranted ? "All" : "Not all"} privileges are granted to ${currentRole.label}`}
              />
            </label>
          </div>

          <div className="permissions-grid" role="list" aria-label={`${currentRole.label} privileges`}>
            {PERMISSIONS.map((permission) => (
              <label className="permission-check" key={permission.label} role="listitem">
                <span>{permission.label}</span>
                <input
                  type="checkbox"
                  checked={permission.allowed[role]}
                  readOnly
                  disabled
                  aria-label={`${permission.label} for ${currentRole.label}`}
                />
              </label>
            ))}
          </div>

          <p className="permissions-note">
            Role access is enforced by SupportIQ. These privileges are fixed so every account with the
            same role has the same boundaries.
          </p>
        </div>
      </Card>
    </>
  );
}
