import React, { useState, useEffect } from 'react';
import {
  Building2,
  Phone,
  Mail,
  ShieldAlert,
  CheckCircle2,
  XCircle,
  Clock,
  Layers,
  BookOpen,
  Calendar,
  MessageSquare,
  TrendingUp,
  Plus,
  Trash2,
  Edit2,
  Sparkles,
  ToggleLeft,
  ToggleRight,
  HelpCircle,
} from 'lucide-react';
import { apiClient } from '../../lib/apiClient';
import { ClientRecord, ClientServiceRecord } from '../../types';
import { KnowledgeEditor } from './KnowledgeEditor';
import { BookingCalendar } from './BookingCalendar';
import { ApprovalQueue } from './ApprovalQueue';
import { ConversationInbox } from './ConversationInbox';
import { ClientRoiReport } from './ClientRoiReport';

interface ClientConsoleProps {
  clientId: string;
  onBack?: () => void;
}

export const ClientConsole: React.FC<ClientConsoleProps> = ({ clientId, onBack }) => {
  const [client, setClient] = useState<ClientRecord | null>(null);
  const [services, setServices] = useState<ClientServiceRecord[]>([]);
  const [knowledgeCount, setKnowledgeCount] = useState(0);
  const [channels, setChannels] = useState<any[]>([]);
  const [approvedDrafts, setApprovedDrafts] = useState(0);
  const [groundingViolations, setGroundingViolations] = useState(0);
  const [activeTab, setActiveTab] = useState<
    'conversations' | 'approvals' | 'knowledge' | 'services' | 'bookings' | 'roi'
  >('conversations');
  const [loading, setLoading] = useState(true);

  // New Service Form
  const [isAddingService, setIsAddingService] = useState(false);
  const [newServiceName, setNewServiceName] = useState('');
  const [newServiceDesc, setNewServiceDesc] = useState('');
  const [newServiceDuration, setNewServiceDuration] = useState(30);
  const [newServicePrice, setNewServicePrice] = useState<string>('');

  const fetchClientDetails = async () => {
    setLoading(true);
    try {
      const c = await apiClient.get<ClientRecord>(`/api/clients/${clientId}`);
      const svcs = await apiClient.get<ClientServiceRecord[]>(`/api/clients/${clientId}/services`);
      const kb = await apiClient.get<any[]>(`/api/clients/${clientId}/knowledge`);
      const chs = await apiClient.get<any[]>(`/api/clients/${clientId}/channels`);
      const readiness = await apiClient.get<any>(`/api/clients/${clientId}/auto-readiness`);

      setClient(c);
      setServices(svcs);
      setKnowledgeCount(kb.length);
      setChannels(chs);
      setApprovedDrafts(readiness.approvedDrafts || 0);
      setGroundingViolations(readiness.groundingViolations || 0);
    } catch (err) {
      console.error('Failed to load client details:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchClientDetails();
  }, [clientId]);

  const handleAddService = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newServiceName.trim()) return;

    try {
      await apiClient.post(`/api/clients/${clientId}/services`, {
        name: newServiceName.trim(),
        description: newServiceDesc.trim() || undefined,
        durationMinutes: Number(newServiceDuration),
        price: newServicePrice ? Number(newServicePrice) : null,
        currency: 'USD',
        isActive: true,
      });
      setNewServiceName('');
      setNewServiceDesc('');
      setIsAddingService(false);
      await fetchClientDetails();
    } catch (err) {
      console.error('Failed to add service:', err);
    }
  };

  const handleDeleteService = async (svcId: string) => {
    if (!confirm('Are you sure you want to remove this service?')) return;
    try {
      await apiClient.delete(`/api/clients/${clientId}/services/${svcId}`);
      await fetchClientDetails();
    } catch (err) {
      console.error('Failed to delete service:', err);
    }
  };

  const handleToggleMode = async () => {
    if (!client) return;
    const targetMode = client.agentMode === 'assist' ? 'auto' : 'assist';

    if (targetMode === 'auto' && !isAutoReady) {
      alert('Cannot enable Autonomous mode until all 4 readiness checklist items pass.');
      return;
    }
    if (targetMode === 'auto' && !window.confirm('Enable auto mode for this client? The agent may send approved-grounded replies automatically.')) return;

    try {
      await apiClient.post(`/api/clients/${clientId}/agent-mode`, {
        agentMode: targetMode,
        confirmAutoMode: targetMode === 'auto',
      });
      setClient({ ...client, agentMode: targetMode });
    } catch (err) {
      console.error('Failed to toggle agent mode:', err);
    }
  };

  if (loading || !client) {
    return <div className="p-12 text-center text-slate-400">Loading client workspace...</div>;
  }

  // 4 Auto-Mode Readiness Checks
  const hasChannel = channels.some((channel) => channel.status === 'connected');
  const hasMinServices = services.filter((s) => s.isActive && s.price !== null).length >= 3;
  const hasMinKnowledge = knowledgeCount >= 5;
  const hasEscalation = Boolean(client.escalationPhone || client.escalationEmail);
  const hasApprovedDrafts = approvedDrafts >= 20 && groundingViolations === 0;
  const isAutoReady = hasChannel && hasMinServices && hasEscalation && hasApprovedDrafts;

  return (
    <div className="space-y-6">
      {/* Top Client Bar */}
      <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-black text-slate-900 dark:text-white flex items-center gap-2">
              <Building2 className="w-7 h-7 text-indigo-600 dark:text-indigo-400" />
              {client.businessName}
            </h1>
            <span className="px-3 py-1 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 rounded-full text-xs font-semibold">
              {client.category} • {client.city}
            </span>
          </div>

          <div className="flex items-center gap-4 text-xs text-slate-500 dark:text-slate-400 mt-2">
            <span className="flex items-center gap-1">
              <Phone className="w-3.5 h-3.5 text-slate-400" />
              {client.escalationPhone || 'No phone set'}
            </span>
            <span className="flex items-center gap-1">
              <Mail className="w-3.5 h-3.5 text-slate-400" />
              {client.escalationEmail || 'No email set'}
            </span>
          </div>
        </div>

        {/* Mode Switch & Checklist Drawer */}
        <div className="flex items-center gap-3">
          <div className="p-3 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 text-right">
            <div className="text-[11px] text-slate-400 font-semibold uppercase">Operating Mode</div>
            <div className="text-sm font-bold text-slate-900 dark:text-white capitalize flex items-center justify-end gap-1">
              {client.agentMode === 'auto' ? (
                <span className="text-emerald-600 dark:text-emerald-400 font-black">AUTO (Autonomous)</span>
              ) : (
                <span className="text-indigo-600 dark:text-indigo-400 font-black">ASSIST (Human-in-the-Loop)</span>
              )}
            </div>
          </div>

          <button
            onClick={handleToggleMode}
            className={`px-4 py-2.5 rounded-xl font-bold text-xs shadow-sm transition flex items-center gap-2 ${
              client.agentMode === 'auto'
                ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                : 'bg-indigo-600 hover:bg-indigo-700 text-white'
            }`}
          >
            {client.agentMode === 'auto' ? (
              <>
                <ToggleRight className="w-4 h-4" />
                Switch to Assist Mode
              </>
            ) : (
              <>
                <ToggleLeft className="w-4 h-4" />
                Switch to Auto Mode
              </>
            )}
          </button>
        </div>
      </div>

      {/* Auto-Mode Readiness Bar (if in Assist mode) */}
      {client.agentMode === 'assist' && (
        <div className="p-4 bg-indigo-50/50 dark:bg-indigo-950/20 rounded-xl border border-indigo-100 dark:border-indigo-900/40 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            <span className="text-xs font-bold text-indigo-900 dark:text-indigo-200">
              Auto-Mode Safety Checklist:
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs font-semibold">
            <span className={`flex items-center gap-1 ${hasChannel ? 'text-emerald-600' : 'text-slate-400'}`}>
              {hasChannel ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
              Channel Connected
            </span>
            <span className={`flex items-center gap-1 ${hasMinServices ? 'text-emerald-600' : 'text-slate-400'}`}>
              {hasMinServices ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
              ≥3 Services ({services.filter((s) => s.isActive).length}/3)
            </span>
            <span className={`flex items-center gap-1 ${hasMinKnowledge ? 'text-emerald-600' : 'text-slate-400'}`}>
              {hasMinKnowledge ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
              ≥5 Knowledge Chunks ({knowledgeCount}/5)
            </span>
            <span className={`flex items-center gap-1 ${hasEscalation ? 'text-emerald-600' : 'text-slate-400'}`}>
              {hasEscalation ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
              Escalation Contact
            </span>
            <span className={`flex items-center gap-1 ${hasApprovedDrafts ? 'text-emerald-600' : 'text-slate-400'}`}>
              {hasApprovedDrafts ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
              ≥20 approved drafts ({approvedDrafts}/20), no grounding violations ({groundingViolations})
            </span>
          </div>
        </div>
      )}

      {/* Tabs Bar */}
      <div className="flex gap-2 border-b border-slate-200 dark:border-slate-800 pb-2 overflow-x-auto text-xs font-semibold">
        <button
          onClick={() => setActiveTab('conversations')}
          className={`px-4 py-2 rounded-xl transition flex items-center gap-1.5 ${
            activeTab === 'conversations'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:text-slate-900 border border-slate-200 dark:border-slate-800'
          }`}
        >
          <MessageSquare className="w-4 h-4" />
          Conversations Inbox
        </button>

        <button
          onClick={() => setActiveTab('approvals')}
          className={`px-4 py-2 rounded-xl transition flex items-center gap-1.5 ${
            activeTab === 'approvals'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:text-slate-900 border border-slate-200 dark:border-slate-800'
          }`}
        >
          <CheckCircle2 className="w-4 h-4" />
          Approval Queue
        </button>

        <button
          onClick={() => setActiveTab('knowledge')}
          className={`px-4 py-2 rounded-xl transition flex items-center gap-1.5 ${
            activeTab === 'knowledge'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:text-slate-900 border border-slate-200 dark:border-slate-800'
          }`}
        >
          <BookOpen className="w-4 h-4" />
          Knowledge Base ({knowledgeCount})
        </button>

        <button
          onClick={() => setActiveTab('services')}
          className={`px-4 py-2 rounded-xl transition flex items-center gap-1.5 ${
            activeTab === 'services'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:text-slate-900 border border-slate-200 dark:border-slate-800'
          }`}
        >
          <Layers className="w-4 h-4" />
          Offered Services ({services.length})
        </button>

        <button
          onClick={() => setActiveTab('bookings')}
          className={`px-4 py-2 rounded-xl transition flex items-center gap-1.5 ${
            activeTab === 'bookings'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:text-slate-900 border border-slate-200 dark:border-slate-800'
          }`}
        >
          <Calendar className="w-4 h-4" />
          Booking Calendar
        </button>

        <button
          onClick={() => setActiveTab('roi')}
          className={`px-4 py-2 rounded-xl transition flex items-center gap-1.5 ${
            activeTab === 'roi'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:text-slate-900 border border-slate-200 dark:border-slate-800'
          }`}
        >
          <TrendingUp className="w-4 h-4" />
          Monthly ROI Report
        </button>
      </div>

      {/* Tab Content */}
      <div className="pt-2">
        {activeTab === 'conversations' && <ConversationInbox initialClientId={clientId} />}
        {activeTab === 'approvals' && <ApprovalQueue clientId={clientId} onActionComplete={fetchClientDetails} />}
        {activeTab === 'knowledge' && <KnowledgeEditor clientId={clientId} />}
        {activeTab === 'bookings' && <BookingCalendar clientId={clientId} />}
        {activeTab === 'roi' && <ClientRoiReport clientId={clientId} clientName={client.businessName} />}

        {activeTab === 'services' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Layers className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                Configured Services & Durations
              </h3>

              <button
                onClick={() => setIsAddingService(!isAddingService)}
                className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 shadow-sm transition"
              >
                <Plus className="w-4 h-4" />
                Add Service
              </button>
            </div>

            {isAddingService && (
              <form
                onSubmit={handleAddService}
                className="p-4 bg-white dark:bg-slate-900 rounded-xl border border-indigo-200 dark:border-indigo-800 space-y-3 shadow-sm"
              >
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Service Name
                    </label>
                    <input
                      type="text"
                      value={newServiceName}
                      onChange={(e) => setNewServiceName(e.target.value)}
                      placeholder="e.g. Dental Scaling, Laser Consultation"
                      className="w-full px-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg"
                      required
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Duration (Minutes)
                    </label>
                    <input
                      type="number"
                      value={newServiceDuration}
                      onChange={(e) => setNewServiceDuration(Number(e.target.value))}
                      className="w-full px-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg"
                      required
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Price (USD, optional)
                    </label>
                    <input
                      type="number"
                      value={newServicePrice}
                      onChange={(e) => setNewServicePrice(e.target.value)}
                      placeholder="Leave blank for null"
                      className="w-full px-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Description (optional)
                  </label>
                  <input
                    type="text"
                    value={newServiceDesc}
                    onChange={(e) => setNewServiceDesc(e.target.value)}
                    placeholder="Short description for customer clarity"
                    className="w-full px-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg"
                  />
                </div>

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setIsAddingService(false)}
                    className="px-3 py-1.5 text-xs text-slate-500"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold"
                  >
                    Save Service
                  </button>
                </div>
              </form>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {services.map((svc) => (
                <div
                  key={svc.id}
                  className="p-4 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between"
                >
                  <div>
                    <h4 className="font-bold text-xs text-slate-900 dark:text-white">{svc.name}</h4>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      {svc.durationMinutes} mins • {svc.price ? `${svc.currency || 'USD'} ${svc.price}` : 'Price upon inquiry'}
                    </p>
                  </div>

                  <button
                    onClick={() => handleDeleteService(svc.id)}
                    className="p-1 text-slate-400 hover:text-rose-500 transition"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
