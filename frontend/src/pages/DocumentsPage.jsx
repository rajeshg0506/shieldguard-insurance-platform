import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { formatDate, formatFileSize } from "../utils/format";
import { DownloadIcon, FolderIcon, SearchIcon, TrashIcon, UploadIcon } from "../components/Icons";
import { ConfirmDialog, EmptyState, LoadingState, Modal, Pagination } from "../components/UI";

export default function DocumentsPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const isStaff = user?.role === "ADMIN" || user?.role === "AGENT";
  const fileInputRef = useRef(null);

  const [data, setData] = useState({ items: [], pagination: null });
  const [customers, setCustomers] = useState([]);
  const [policies, setPolicies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState({ search: "", category: "" });
  const [page, setPage] = useState(1);

  const [uploadOpen, setUploadOpen] = useState(false);
  const [file, setFile] = useState(null);
  const [uploadMeta, setUploadMeta] = useState({ category: "POLICY", customerId: "", policyId: "" });
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const [reloadKey, setReloadKey] = useState(0);
  const loadDocuments = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const reqs = [
      api.get("/documents", {
        page,
        limit: 15,
        search: filters.search,
        category: filters.category,
      }),
      api.get("/policies", { limit: 100 }),
    ];
    if (isStaff && customers.length === 0) {
      reqs.push(api.get("/customers", { limit: 100 }));
    }
    Promise.all(reqs)
      .then(([res, pRes, cRes]) => {
        if (cancelled) return;
        setData(res.data);
        setPolicies(pRes.data?.items || []);
        if (cRes) setCustomers(cRes.data?.items || []);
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
  }, [customers.length, filters, isStaff, page, reloadKey, showToast]);

  const handleUpload = async (e) => {
    e.preventDefault();
    if (!file) {
      showToast("Please choose a file to upload", "error");
      return;
    }
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("category", uploadMeta.category);
      if (uploadMeta.policyId) fd.append("policyId", uploadMeta.policyId);
      else if (uploadMeta.customerId) fd.append("customerId", uploadMeta.customerId);

      await api.upload("/documents", fd);
      showToast("Document uploaded safely");
      setUploadOpen(false);
      setFile(null);
      loadDocuments();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.del(`/documents/${deleteTarget.id}`);
      showToast("Document deleted");
      setDeleteTarget(null);
      loadDocuments();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h2>Document Vault</h2>
          <p className="page-subtitle">Securely upload, categorize, and download KYC, policy, and claim files.</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-primary" onClick={() => setUploadOpen(true)}>
            <UploadIcon size={16} /> Upload Document
          </button>
        </div>
      </div>

      <div className="card">
        <div className="toolbar">
          <div className="search-box">
            <SearchIcon />
            <input
              placeholder="Search filename..."
              value={filters.search}
              onChange={(e) => {
                setFilters((p) => ({ ...p, search: e.target.value }));
                setPage(1);
              }}
            />
          </div>
          <select
            value={filters.category}
            onChange={(e) => {
              setFilters((p) => ({ ...p, category: e.target.value }));
              setPage(1);
            }}
          >
            <option value="">All Categories</option>
            <option value="KYC">KYC</option>
            <option value="POLICY">Policy</option>
            <option value="CLAIM">Claim</option>
            <option value="PAYMENT">Payment</option>
            <option value="OTHER">Other</option>
          </select>
        </div>

        {loading ? (
          <LoadingState label="Loading documents..." />
        ) : data.items.length === 0 ? (
          <EmptyState
            icon={<FolderIcon size={32} />}
            title="No documents uploaded yet"
            description="Upload PDFs, images, or Word documents (up to 5 MB)."
          />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>File</th>
                  <th>Category</th>
                  <th>Linked To</th>
                  <th>Size</th>
                  <th>Uploaded</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((doc) => (
                  <tr key={doc.id}>
                    <td>
                      <div className="cell-primary">{doc.fileName}</div>
                      <div className="cell-sub">{doc.mimeType}</div>
                    </td>
                    <td><span className="badge badge-info">{doc.category}</span></td>
                    <td>
                      <div>{doc.customer?.user?.name}</div>
                      {doc.policy && <div className="cell-sub mono">{doc.policy.policyNumber}</div>}
                      {doc.claim && <div className="cell-sub mono">{doc.claim.claimNumber}</div>}
                    </td>
                    <td>{formatFileSize(doc.fileSize)}</td>
                    <td>{formatDate(doc.uploadedAt)}</td>
                    <td>
                      <div className="row-actions">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() =>
                            api
                              .downloadFile(`/documents/${doc.id}/download`, doc.fileName)
                              .catch((err) => showToast(err.message, "error"))
                          }
                        >
                          <DownloadIcon size={14} /> Download
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ color: "var(--danger)" }}
                          onClick={() => setDeleteTarget(doc)}
                          aria-label="Delete document"
                        >
                          <TrashIcon />
                        </button>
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

      {uploadOpen && (
        <Modal
          title="Upload Document"
          onClose={() => setUploadOpen(false)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setUploadOpen(false)}>
                Cancel
              </button>
              <button type="submit" form="upload-form" className="btn btn-primary" disabled={uploading || !file}>
                {uploading ? "Uploading..." : "Upload File"}
              </button>
            </>
          }
        >
          <form id="upload-form" onSubmit={handleUpload} className="form-grid">
            <div className="form-field full">
              <div
                className={`dropzone ${dragging ? "dragging" : ""}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  const dropped = e.dataTransfer.files?.[0];
                  if (dropped) setFile(dropped);
                }}
                onClick={() => fileInputRef.current?.click()}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  hidden
                  accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx"
                  onChange={(e) => setFile(e.target.files?.[0] || null)}
                />
                <UploadIcon size={26} />
                <div style={{ marginTop: 8, fontWeight: 600 }}>
                  {file ? file.name : "Click or drag a file here"}
                </div>
                <div className="form-hint" style={{ marginTop: 4 }}>
                  {file
                    ? formatFileSize(file.size)
                    : "PDF, PNG, JPG, WEBP, DOC, DOCX • Max 5 MB"}
                </div>
              </div>
            </div>

            <div className="form-field">
              <label>Category</label>
              <select
                value={uploadMeta.category}
                onChange={(e) => setUploadMeta((p) => ({ ...p, category: e.target.value }))}
              >
                <option value="KYC">KYC Identity</option>
                <option value="POLICY">Policy Document</option>
                <option value="CLAIM">Claim Evidence</option>
                <option value="PAYMENT">Payment Proof</option>
                <option value="OTHER">Other</option>
              </select>
            </div>

            <div className="form-field">
              <label>Link to Policy (optional)</label>
              <select
                value={uploadMeta.policyId}
                onChange={(e) => setUploadMeta((p) => ({ ...p, policyId: e.target.value }))}
              >
                <option value="">None</option>
                {policies.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.policyNumber} ({p.policyType})
                  </option>
                ))}
              </select>
            </div>

            {isStaff && !uploadMeta.policyId && (
              <div className="form-field full">
                <label>Customer</label>
                <select
                  required
                  value={uploadMeta.customerId}
                  onChange={(e) => setUploadMeta((p) => ({ ...p, customerId: e.target.value }))}
                >
                  <option value="">Select customer...</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.user?.name} ({c.user?.email})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </form>
        </Modal>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Delete Document"
          message={`Permanently delete '${deleteTarget.fileName}' from the vault?`}
          confirmLabel="Delete"
          loading={deleting}
          onConfirm={handleDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
