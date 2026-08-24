import React, { useState, useEffect } from 'react';
import {
  FileCode,
  Bot,
  ExternalLink,
  Eye,
  MessageSquare,
  Sparkles,
  CheckCircle,
  Clock,
  Trash2,
  Share2,
} from 'lucide-react';
import { apiClient } from '../../lib/apiClient';
import { ProofAssetRecord, DemoAgentRecord } from '../../types';

export const ProofReviewPanel: React.FC = () => {
  const [proofAssets, setProofAssets] = useState<ProofAssetRecord[]>([]);
  const [demoAgents, setDemoAgents] = useState<DemoAgentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<'proofs' | 'demos'>('proofs');

  const fetchAssets = async () => {
    setLoading(true);
    try {
      const proofs = await apiClient.get<ProofAssetRecord[]>('/api/proof/assets');
      const demos = await apiClient.get<DemoAgentRecord[]>('/api/demo/agents');
      setProofAssets(proofs);
      setDemoAgents(demos);
    } catch (err) {
      console.error('Failed to load proof assets:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAssets();
  }, []);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Sparkles className="w-6 h-6 text-indigo-600 dark:text-indigo-400" />
            Verifiable Proof Assets & Interactive Demo Agents
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Deterministic, mobile-first audit reports and bespoke AI trial assistants created for high-value prospects.
          </p>
        </div>

        <div className="flex bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl text-xs font-semibold">
          <button
            onClick={() => setActiveTab('proofs')}
            className={`px-4 py-2 rounded-lg transition flex items-center gap-1.5 ${
              activeTab === 'proofs'
                ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                : 'text-slate-500 hover:text-slate-700'
            }`}
          >
            <FileCode className="w-4 h-4" />
            Audit Reports ({proofAssets.length})
          </button>
          <button
            onClick={() => setActiveTab('demos')}
            className={`px-4 py-2 rounded-lg transition flex items-center gap-1.5 ${
              activeTab === 'demos'
                ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                : 'text-slate-500 hover:text-slate-700'
            }`}
          >
            <Bot className="w-4 h-4" />
            Demo Agents ({demoAgents.length})
          </button>
        </div>
      </div>

      {loading ? (
        <div className="p-12 text-center text-slate-400">Loading proof assets...</div>
      ) : activeTab === 'proofs' ? (
        proofAssets.length === 0 ? (
          <div className="p-12 text-center bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 text-slate-400">
            No proof assets generated yet. Trigger proof generation on qualified leads from the leads board.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {proofAssets.map((asset) => (
              <div
                key={asset.id}
                className="p-5 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 transition shadow-sm space-y-3"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs px-2.5 py-0.5 bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 font-bold rounded-full border border-indigo-200 dark:border-indigo-800">
                    {asset.assetType.replace(/_/g, ' ').toUpperCase()}
                  </span>

                  <span className="text-xs text-slate-400 flex items-center gap-1">
                    <Eye className="w-3.5 h-3.5" />
                    {asset.viewCount} views
                  </span>
                </div>

                <div>
                  <h4 className="font-bold text-sm text-slate-900 dark:text-white">
                    Lead #{asset.leadId.slice(0, 8)}
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Deterministic facts verified: {asset.facts.length} claims
                  </p>
                </div>

                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
                  <span className="text-[11px] text-slate-400">
                    Created {new Date(asset.createdAt).toLocaleDateString()}
                  </span>

                  <a
                    href={asset.publicUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 shadow-xs transition"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Open Live Report
                  </a>
                </div>
              </div>
            ))}
          </div>
        )
      ) : demoAgents.length === 0 ? (
        <div className="p-12 text-center bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 text-slate-400">
          No interactive trial demo agents provisioned yet.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {demoAgents.map((demo) => (
            <div
              key={demo.id}
              className="p-5 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 transition shadow-sm space-y-3"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs px-2.5 py-0.5 bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 font-bold rounded-full border border-emerald-200 dark:border-emerald-800">
                  STATUS: {demo.status.toUpperCase()}
                </span>

                <span className="text-xs text-slate-400 flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5" />
                  Expires in 14d
                </span>
              </div>

              <div>
                <h4 className="font-bold text-sm text-slate-900 dark:text-white">
                  Demo Slug: <span className="font-mono text-indigo-600 dark:text-indigo-400">{demo.slug}</span>
                </h4>
                <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400 mt-1">
                  <span>Views: {demo.viewCount}</span>
                  <span>Chats: {demo.engagedCount}</span>
                  <span className="text-emerald-600 dark:text-emerald-400 font-bold">
                    Booking Intent: {demo.bookingIntentCount}
                  </span>
                </div>
              </div>

              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
                <span className="text-[11px] text-slate-400">
                  Provisioned for Lead #{demo.leadId.slice(0, 8)}
                </span>

                <a
                  href={`/demo/${demo.slug}`}
                  target="_blank"
                  rel="noreferrer"
                  className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 shadow-xs transition"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Open Demo Assistant
                </a>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
