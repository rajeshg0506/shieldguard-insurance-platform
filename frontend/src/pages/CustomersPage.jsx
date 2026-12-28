import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { formatCurrency, formatDate, formatDateInput } from "../utils/format";
import { DownloadIcon, PlusIcon, SearchIcon, UsersIcon } from "../components/Icons";
import { ConfirmDialog, EmptyState, LoadingState, Modal, Pagination, StatusBadge } from "../components/UI";

const EMPTY_FORM = {
  name: "",
  email: "",
  password: "",
  phone: "",
  dob: "1992-01-01",
  address: "",
  emergencyContact: "",
  nationalId: "",
  agentId: "",
};

export default function CustomersPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const isAdmin = user?.role === "ADMIN";
  const canManageCustomers = user?.role === "ADMIN" || user?.role === "AGENT";

  const [data, setData] = useState({ items: [], pagination: null });
  const [agents, setAgents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [unassignedOnly, setUnassignedOnly] = useState(false);

  const [modalMode, setModalMode] = useState(null); // "create" | "edit"
  const [selected, setSelected] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  const [detail, setDetail] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const [reloadKey, setReloadKey] = useState(0);
  const loadCustomers = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const endpoint = isAdmin && unassignedOnly ? "/customers/unassigned" : "/customers";
    const reqs = [api.get(endpoint, { page, limit: 15, search })];
    if (canManageCustomers) {
      reqs.push(api.get("/customers/agents"));
    }
    Promise.all(reqs)
      .then(([res, agentRes]) => {
        if (cancelled) return;
        setData(res.data);
        if (agentRes) setAgents(agentRes.data || []);
      })
      .catch((err) => {
        if (!cancelled) showToast(err.message, "error");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [canManageCustomers, isAdmin, page, reloadKey, search, showToast, unassignedOnly]);

  const handleAssignAgent = async (customerId, agentIdValue) => {
    try {
      await api.patch(`/customers/${customerId}/assign-agent`, {
        agentId: agentIdValue ? Number(agentIdValue) : null,
      });
      showToast(agentIdValue ? "Agent assigned" : "Customer unassigned");
      loadCustomers();
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  const openCreate = () => {
    setForm(EMPTY_FORM);
    setSelected(null);
    setModalMode("create");
  };

  const openEdit = (customer) => {
    setSelected(customer);
    setForm({
      name: customer.user?.name || "",
      email: customer.user?.email || "",
      password: "",
      phone: customer.phone || "",
      dob: formatDateInput(customer.dob),
      address: customer.address || "",
      emergencyContact: customer.emergencyContact || "",
      nationalId: customer.nationalId || "",
      agentId: customer.agentId || "",
      isActive: customer.user?.isActive ?? true,
    });
    setModalMode("edit");
  };

  const openDetail = async (id) => {
    try {
      const res = await api.get(`/customers/${id}`);
      setDetail(res.data);
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (modalMode === "create") {
        await api.post("/customers", {
          ...form,
          agentId: form.agentId ? Number(form.agentId) : null,
          emergencyContact: form.emergencyContact || null,
          nationalId: form.nationalId || null,
        });
        showToast("Customer created successfully");
      } else {
        await api.patch(`/customers/${selected.id}`, {
          name: form.name,
          phone: form.phone,
          dob: form.dob,
          address: form.address,
          emergencyContact: form.emergencyContact || null,
          nationalId: form.nationalId || null,
          agentId: isAdmin ? (form.agentId ? Number(form.agentId) : null) : undefined,
          isActive: isAdmin ? form.isActive : undefined,
        });
        showToast("Customer updated successfully");
      }
      setModalMode(null);
      loadCustomers();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.post(`/customers/${deleteTarget.id}/deactivate`);
      showToast("Customer deactivated and active sessions revoked");
      setDeleteTarget(null);
      loadCustomers();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setDeleting(false);
    }
  };

  const handleExport = async () => {
    try {
      await api.downloadFile("/customers/export", "customers-export.csv", { search });
      showToast("CSV export downloaded");
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h2>Customers</h2>
          <p className="page-subtitle">Manage policyholder profiles, agent assignments, and linked policies.</p>
        </div>
        <div className="page-actions">
          {canManageCustomers && (
            <>
              <button type="button" className="btn btn-secondary" onClick={handleExport}>
                <DownloadIcon /> Export CSV
              </button>
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                <PlusIcon /> Add Customer
              </button>
            </>
          )}
        </div>
      </div>

      <div className="card">
        <div className="toolbar">
          <div className="search-box">
            <SearchIcon />
            <input
              placeholder="Search name, email, phone..."
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </div>
          {isAdmin && (
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={unassignedOnly}
                onChange={(e) => {
                  setUnassignedOnly(e.target.checked);
                  setPage(1);
                }}
              />
              Unassigned Queue
            </label>
          )}
        </div>

        {loading ? (
          <LoadingState label="Loading customers..." />
        ) : data.items.length === 0 ? (
          <EmptyState
            icon={<UsersIcon size={32} />}
            title="No customers found"
            description="Create your first policyholder profile or adjust your search filter."
          />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Policyholder</th>
                  <th>Phone</th>
                  <th>Assigned Agent</th>
                  <th>Policies</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <div className="cell-primary">{c.user?.name}</div>
                      <div className="cell-sub">{c.user?.email}</div>
                    </td>
                    <td>{c.phone}</td>
                    <td>
                      {isAdmin ? (
                        <select
                          aria-label={`Assign agent for ${c.user?.name}`}
                          value={c.agentId || ""}
                          onChange={(e) => handleAssignAgent(c.id, e.target.value)}
                          style={{ padding: "5px 8px", fontSize: 12.5 }}
                        >
                          <option value="">Unassigned</option>
                          {agents.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        c.agent?.name || <span style={{ color: "var(--text-muted)" }}>Unassigned</span>
                      )}
                    </td>
                    <td>{c._count?.policies ?? 0}</td>
                    <td>
                      <StatusBadge status={c.user?.isActive ? "ACTIVE" : "CANCELLED"} />
                    </td>
                    <td>
                      <div className="row-actions">
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => openDetail(c.id)}>
                          View
                        </button>
                        {canManageCustomers && (
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => openEdit(c)}>
                            Edit
                          </button>
                        )}
                        {isAdmin && c.user?.isActive && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            style={{ color: "var(--danger)" }}
                            onClick={() => setDeleteTarget(c)}
                            aria-label="Deactivate customer"
                          >
                            Deactivate
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <Pagination pagination={data.pagination} onPageChange={setPage} />
      </div>

      {modalMode && (
        <Modal
          title={modalMode === "create" ? "Add Customer" : "Edit Customer"}
          onClose={() => setModalMode(null)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setModalMode(null)}>
                Cancel
              </button>
              <button type="submit" form="customer-form" className="btn btn-primary" disabled={saving}>
                {saving ? "Saving..." : modalMode === "create" ? "Create Customer" : "Save Changes"}
              </button>
            </>
          }
        >
          <form id="customer-form" onSubmit={handleSave} className="form-grid">
            <div className="form-field">
              <label>Full Name</label>
              <input required value={form.name} onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))} />
            </div>
            <div className="form-field">
              <label>Email</label>
              <input
                type="email"
                required
                disabled={modalMode === "edit"}
                value={form.email}
                onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))}
              />
            </div>
            {modalMode === "create" && (
              <div className="form-field full">
                <label>Temporary Password</label>
                <input
                  type="password"
                  required
                  placeholder="Min 8 chars, letters & numbers"
                  value={form.password}
                  onChange={(e) => setForm((p) => ({ ...p, password: e.target.value }))}
                />
              </div>
            )}
            <div className="form-field">
              <label>Phone</label>
              <input required value={form.phone} onChange={(e) => setForm((p) => ({ ...p, phone: e.target.value }))} />
            </div>
            <div className="form-field">
              <label>Date of Birth</label>
              <input type="date" required value={form.dob} onChange={(e) => setForm((p) => ({ ...p, dob: e.target.value }))} />
            </div>
            <div className="form-field full">
              <label>Address</label>
              <input required value={form.address} onChange={(e) => setForm((p) => ({ ...p, address: e.target.value }))} />
            </div>
            <div className="form-field">
              <label>Emergency Contact</label>
              <input
                value={form.emergencyContact}
                onChange={(e) => setForm((p) => ({ ...p, emergencyContact: e.target.value }))}
              />
            </div>
            <div className="form-field">
              <label>National ID (optional)</label>
              <input value={form.nationalId} onChange={(e) => setForm((p) => ({ ...p, nationalId: e.target.value }))} />
            </div>
            {isAdmin && (
              <div className="form-field">
                <label>Assigned Agent</label>
                <select value={form.agentId} onChange={(e) => setForm((p) => ({ ...p, agentId: e.target.value }))}>
                  <option value="">Unassigned</option>
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.role})
                    </option>
                  ))}
                </select>
              </div>
            )}
            {isAdmin && modalMode === "edit" && (
              <div className="form-field">
                <label>Account Status</label>
                <select
                  value={String(form.isActive)}
                  onChange={(e) => setForm((p) => ({ ...p, isActive: e.target.value === "true" }))}
                >
                  <option value="true">Active</option>
                  <option value="false">Deactivated</option>
                </select>
              </div>
            )}
          </form>
        </Modal>
      )}

      {detail && (
        <Modal title={`Customer 360 — ${detail.user?.name}`} onClose={() => setDetail(null)} size="lg">
          <div className="detail-grid" style={{ marginBottom: 20 }}>
            <div>
              <div className="detail-item-label">Email</div>
              <div className="detail-item-value">{detail.user?.email}</div>
            </div>
            <div>
              <div className="detail-item-label">Phone</div>
              <div className="detail-item-value">{detail.phone}</div>
            </div>
            <div>
              <div className="detail-item-label">Date of Birth</div>
              <div className="detail-item-value">{formatDate(detail.dob)}</div>
            </div>
            <div>
              <div className="detail-item-label">Assigned Agent</div>
              <div className="detail-item-value">{detail.agent?.name || "Unassigned"}</div>
            </div>
            <div style={{ gridColumn: "1 / -1" }}>
              <div className="detail-item-label">Address</div>
              <div className="detail-item-value">{detail.address}</div>
            </div>
          </div>

          <h4 style={{ fontSize: 14, marginBottom: 10 }}>Policies ({detail.policies?.length || 0})</h4>
          {detail.policies?.length ? (
            <div className="table-wrap" style={{ border: "1px solid var(--border)", borderRadius: 10 }}>
              <table>
                <thead>
                  <tr>
                    <th>Policy #</th>
                    <th>Type</th>
                    <th>Coverage</th>
                    <th>Premium</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.policies.map((p) => (
                    <tr key={p.id}>
                      <td className="mono">{p.policyNumber}</td>
                      <td>{p.policyType}</td>
                      <td>{formatCurrency(p.coverageAmount)}</td>
                      <td>{formatCurrency(p.premiumAmount)}</td>
                      <td><StatusBadge status={p.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p style={{ color: "var(--text-muted)", fontSize: 13.5 }}>No policies assigned yet.</p>
          )}
        </Modal>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Deactivate Customer"
          message={`Deactivating ${deleteTarget.user?.name} disables their login and immediately revokes active sessions. Policies, claims, payments, documents, and audit logs are preserved. Continue?`}
          confirmLabel="Deactivate Account"
          loading={deleting}
          onConfirm={handleDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
