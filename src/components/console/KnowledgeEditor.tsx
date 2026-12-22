import React, { useState, useEffect } from 'react';
import {
  BookOpen,
  Plus,
  Search,
  Trash2,
  Edit2,
  Sparkles,
  CheckCircle,
  FileText,
  HelpCircle,
  Shield,
  Layers,
} from 'lucide-react';
import { apiClient } from '../../lib/apiClient';
import { Notice } from './Notice';
import { ClientKnowledgeRecord, KnowledgeKind } from '../../types';

interface KnowledgeEditorProps {
  clientId: string;
}

export const KnowledgeEditor: React.FC<KnowledgeEditorProps> = ({ clientId }) => {
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [records, setRecords] = useState<ClientKnowledgeRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [isAdding, setIsAdding] = useState(false);

  // Form State
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [kind, setKind] = useState<KnowledgeKind>('faq');
  const [language, setLanguage] = useState<'ur' | 'en' | 'mixed'>('mixed');
  const [submitting, setSubmitting] = useState(false);

  const fetchKnowledge = async () => {
    try {
      setRecords(await apiClient.get<ClientKnowledgeRecord[]>(`/api/clients/${clientId}/knowledge`));
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error && err.message ? `Could not load the facts. ${err.message}` : 'Could not load the facts.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchKnowledge();
  }, [clientId]);

  const handleAddChunk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !body.trim() || submitting) return;

    setSubmitting(true);
    try {
      await apiClient.post(`/api/clients/${clientId}/knowledge`, {
        items: [{ title, body, kind, language }],
        updatedBy: 'operator',
      });
      setTitle('');
      setBody('');
      setIsAdding(false);
      await fetchKnowledge();
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error && err.message ? `Could not add the fact. ${err.message}` : 'Could not add the fact.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (chunkId: string) => {
    if (!confirm('Delete this fact? The AI will stop using it.')) return;
    try {
      await apiClient.delete(`/api/clients/${clientId}/knowledge/${chunkId}`);
      setRecords((prev) => prev.filter((r) => r.id !== chunkId));
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error && err.message ? `Could not delete the fact. ${err.message}` : 'Could not delete the fact.');
    }
  };

  const query = searchQuery.trim().toLowerCase();
  const visibleRecords = query ? records.filter((r) => `${r.title} ${r.body}`.toLowerCase().includes(query)) : records;

  const getKindBadge = (k: KnowledgeKind) => {
    switch (k) {
      case 'faq':
        return (
          <span className="flex items-center gap-1 text-xs px-2 py-0.5 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 rounded border border-blue-200 dark:border-blue-800">
            <HelpCircle className="w-3 h-3" /> FAQ
          </span>
        );
      case 'policy':
        return (
          <span className="flex items-center gap-1 text-xs px-2 py-0.5 bg-purple-50 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300 rounded border border-purple-200 dark:border-purple-800">
            <Shield className="w-3 h-3" /> Policy
          </span>
        );
      case 'service':
        return (
          <span className="flex items-center gap-1 text-xs px-2 py-0.5 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 rounded border border-emerald-200 dark:border-emerald-800">
            <Layers className="w-3 h-3" /> Service
          </span>
        );
      case 'pricing':
        return (
          <span className="flex items-center gap-1 text-xs px-2 py-0.5 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 rounded border border-amber-200 dark:border-amber-800">
            <FileText className="w-3 h-3" /> Pricing
          </span>
        );
      default:
        return (
          <span className="flex items-center gap-1 text-xs px-2 py-0.5 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 rounded border border-slate-200 dark:border-slate-700">
            <FileText className="w-3 h-3" /> {k}
          </span>
        );
    }
  };

  return (
    <div className="space-y-4">
      <Notice message={actionError || loadError} onDismiss={actionError ? () => setActionError(null) : undefined} />
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <BookOpen className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
            What the AI knows about this client
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            The AI answers customers only from these facts. Add prices, opening hours and rules here.
          </p>
        </div>

        <button
          onClick={() => setIsAdding(!isAdding)}
          className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 shadow-sm transition"
        >
          <Plus className="w-4 h-4" />
          Add a fact
        </button>
      </div>

      {/* Add Chunk Drawer */}
      {isAdding && (
        <form
          onSubmit={handleAddChunk}
          className="p-4 bg-white dark:bg-slate-900 rounded-xl border border-indigo-200 dark:border-indigo-800 space-y-3 shadow-sm"
        >
          <div className="flex gap-3">
            <div className="flex-1">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Title
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Appointment Cancellation Policy, Whitening Pricing"
                className="w-full px-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Kind
              </label>
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as KnowledgeKind)}
                className="px-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500"
              >
                <option value="faq">FAQ</option>
                <option value="policy">Policy</option>
                <option value="service">Service</option>
                <option value="pricing">Pricing</option>
                <option value="hours">Hours</option>
                <option value="location">Location</option>
                <option value="promo">Promo</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Language
              </label>
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value as any)}
                className="px-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500"
              >
                <option value="mixed">Mixed (Urdu + English)</option>
                <option value="en">English</option>
                <option value="ur">Urdu</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Text
            </label>
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Write the fact the way a customer should hear it."
              rows={3}
              className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500 font-sans"
              required
            />
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setIsAdding(false)}
              className="px-3 py-1.5 text-xs text-slate-500 hover:text-slate-700 font-medium"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold shadow-sm transition"
            >
              {submitting ? 'Saving…' : 'Save'}
            </button>
          </div>
        </form>
      )}

      {/* Search Input */}
      <div className="relative">
        <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search these facts"
          className="w-full pl-9 pr-3 py-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-sm"
        />
      </div>

      {/* Records List */}
      <div className="space-y-2">
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-400">Loading…</div>
        ) : visibleRecords.length === 0 ? (
          <div className="p-8 text-center bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 text-xs text-slate-400">
            {records.length === 0 ? 'Nothing saved yet. Add the first fact so the AI can answer questions.' : 'No fact matches your search.'}
          </div>
        ) : (
          visibleRecords.map((r) => (
            <div
              key={r.id}
              className="p-4 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 transition space-y-2"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  {getKindBadge(r.kind)}
                  <h4 className="font-semibold text-xs text-slate-900 dark:text-white">{r.title}</h4>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() => handleDelete(r.id)}
                    aria-label={`Delete ${r.title}`}
                    title="Delete"
                    className="p-1 text-slate-400 hover:text-rose-500 transition"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed font-sans whitespace-pre-wrap">
                {r.body}
              </p>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
