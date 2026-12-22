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
  PhoneCall,
  Code,
  Radio,
  Play,
  Copy,
  Check,
  Send,
  Loader2,
} from 'lucide-react';
import { apiClient } from '../../lib/apiClient';
import { Notice } from './Notice';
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
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [client, setClient] = useState<ClientRecord | null>(null);
  const [services, setServices] = useState<ClientServiceRecord[]>([]);
  const [knowledgeCount, setKnowledgeCount] = useState(0);
  const [channels, setChannels] = useState<any[]>([]);
  const [approvedDrafts, setApprovedDrafts] = useState(0);
  const [groundingViolations, setGroundingViolations] = useState(0);
  const [activeTab, setActiveTab] = useState<
    'conversations' | 'approvals' | 'knowledge' | 'services' | 'bookings' | 'roi' | 'delivery'
  >('conversations');
  const [loading, setLoading] = useState(true);

  // Delivery Simulator state
  const [simType, setSimType] = useState<'missed_call' | 'web_chat' | 'after_hours'>('missed_call');
  const [simCallerPhone, setSimCallerPhone] = useState('');
  const [simChatMessage, setSimChatMessage] = useState('Hi! Do you have any openings for a consultation this Friday?');
  const [simBusy, setSimBusy] = useState(false);
  const [simResult, setSimResult] = useState<any>(null);
  const [copiedSnippet, setCopiedSnippet] = useState(false);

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
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error && err.message ? `Could not load client details. ${err.message}` : 'Could not load client details.');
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
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error && err.message ? `Could not add service. ${err.message}` : 'Could not add service.');
    }
  };

  const handleDeleteService = async (svcId: string) => {
    if (!confirm('Remove this service?')) return;
    try {
      await apiClient.delete(`/api/clients/${clientId}/services/${svcId}`);
      await fetchClientDetails();
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error && err.message ? `Could not delete service. ${err.message}` : 'Could not delete service.');
    }
  };

  const handleToggleMode = async (isAutoReady: boolean) => {
    if (!client) return;
    const targetMode = client.agentMode === 'auto' ? 'assist' : 'auto';

    if (targetMode === 'auto' && !isAutoReady) {
      return;
    }
    if (targetMode === 'auto' && !window.confirm('Let the AI answer this client’s customers on its own? Messages are then sent without your approval.')) return;

    try {
      await apiClient.post(`/api/clients/${clientId}/agent-mode`, {
        agentMode: targetMode,
        confirmAutoMode: targetMode === 'auto',
      });
      setClient({ ...client, agentMode: targetMode });
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error && err.message ? `Could not toggle agent mode. ${err.message}` : 'Could not toggle agent mode.');
    }
  };

  if (loading || !client) {
    if (loadError) return <Notice message={loadError} />;
    return <div className="p-12 text-center text-slate-400">Loading…</div>;
  }

  // Mirrors the server's checks for POST /agent-mode, so the button is only on when it will work.
  const hasChannel = channels.some((channel) => channel.status === 'connected');
  const hasMinServices = services.filter((s) => s.isActive && s.price !== null).length >= 3;
  const hasEscalation = Boolean(client.escalationPhone || client.escalationEmail);
  const hasApprovedDrafts = approvedDrafts >= 20 && groundingViolations === 0;
  const hasHours = Boolean(client.businessHours);
  const isAutoReady = hasChannel && hasMinServices && hasHours && hasEscalation && hasApprovedDrafts;

  return (
    <div className="space-y-6">
      <Notice message={actionError || loadError} onDismiss={actionError ? () => setActionError(null) : undefined} />
      {/* Top Client Bar */}
      <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-black text-slate-900 dark:text-white flex items-center gap-2">
              <Building2 className="w-7 h-7 text-indigo-600 dark:text-indigo-400" />
              {client.businessName}
            </h1>
            <span className="px-3 py-1 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 rounded-full text-xs font-semibold">
              {client.category} · {client.city}
            </span>
          </div>

          <div className="flex items-center gap-4 text-xs text-slate-500 dark:text-slate-400 mt-2">
            <span className="flex items-center gap-1">
              <Phone className="w-3.5 h-3.5 text-slate-400" />
              {client.escalationPhone || 'No phone number'}
            </span>
            <span className="flex items-center gap-1">
              <Mail className="w-3.5 h-3.5 text-slate-400" />
              {client.escalationEmail || 'No email'}
            </span>
          </div>
        </div>

        {/* Mode Switch & Checklist Drawer */}
        <div className="flex items-center gap-3">
          <div className="p-3 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 text-right">
            <div className="text-[12px] text-slate-400 font-semibold ">Who sends answers</div>
            <div className="text-sm font-bold text-slate-900 dark:text-white flex items-center justify-end gap-1">
              {client.agentMode === 'auto' ? (
                <span className="text-emerald-600 dark:text-emerald-400 font-black">The AI, on its own</span>
              ) : (
                <span className="text-indigo-600 dark:text-indigo-400 font-black">You approve each one</span>
              )}
            </div>
          </div>

          <button
            onClick={() => void handleToggleMode(isAutoReady)}
            disabled={client.agentMode !== 'auto' && !isAutoReady}
            title={client.agentMode !== 'auto' && !isAutoReady ? 'Finish the list below first' : undefined}
            className={`disabled:opacity-50 disabled:cursor-not-allowed px-4 py-2.5 rounded-xl font-bold text-xs shadow-sm transition flex items-center gap-2 ${
              client.agentMode === 'auto'
                ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                : 'bg-indigo-600 hover:bg-indigo-700 text-white'
            }`}
          >
            {client.agentMode === 'auto' ? (
              <>
                <ToggleRight className="w-4 h-4" />
                Approve answers myself
              </>
            ) : (
              <>
                <ToggleLeft className="w-4 h-4" />
                Let the AI send
              </>
            )}
          </button>
        </div>
      </div>

      {/* Auto-Mode Readiness Bar (if in Assist mode) */}
      {client.agentMode !== 'auto' && (
        <div className="p-4 bg-indigo-50/50 dark:bg-indigo-950/20 rounded-xl border border-indigo-100 dark:border-indigo-900/40 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            <span className="text-xs font-bold text-indigo-900 dark:text-indigo-200">
              Before the AI can send on its own:
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs font-semibold">
            <span className={`flex items-center gap-1 ${hasChannel ? 'text-emerald-600 dark:text-emerald-300' : 'text-slate-500 dark:text-slate-400'}`}>
              {hasChannel ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
              Channel connected
            </span>
            <span className={`flex items-center gap-1 ${hasMinServices ? 'text-emerald-600 dark:text-emerald-300' : 'text-slate-500 dark:text-slate-400'}`}>
              {hasMinServices ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
              3 services with a price ({services.filter((s) => s.isActive && s.price !== null).length}/3)
            </span>
            <span className={`flex items-center gap-1 ${hasHours ? 'text-emerald-600 dark:text-emerald-300' : 'text-slate-500 dark:text-slate-400'}`}>
              {hasHours ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
              Opening hours
            </span>
            <span className={`flex items-center gap-1 ${hasEscalation ? 'text-emerald-600 dark:text-emerald-300' : 'text-slate-500 dark:text-slate-400'}`}>
              {hasEscalation ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
              Contact for problems
            </span>
            <span className={`flex items-center gap-1 ${hasApprovedDrafts ? 'text-emerald-600 dark:text-emerald-300' : 'text-slate-500 dark:text-slate-400'}`}>
              {hasApprovedDrafts ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
              20 approved answers ({approvedDrafts}/20), {groundingViolations} made-up facts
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
          Conversations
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
          To approve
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
          What the AI knows ({knowledgeCount})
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
          Services ({services.length})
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
          Bookings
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
          Results
        </button>

        <button
          onClick={() => setActiveTab('delivery')}
          className={`px-4 py-2 rounded-xl transition flex items-center gap-1.5 ${
            activeTab === 'delivery'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:text-slate-900 border border-slate-200 dark:border-slate-800'
          }`}
        >
          <PhoneCall className="w-4 h-4" />
          Missed calls and web forms
        </button>
      </div>

      {/* Tab Content */}
      <div className="pt-2">
        {activeTab === 'conversations' && <ConversationInbox key={clientId} initialClientId={clientId} />}
        {activeTab === 'approvals' && <ApprovalQueue clientId={clientId} onActionComplete={fetchClientDetails} />}
        {activeTab === 'knowledge' && <KnowledgeEditor clientId={clientId} />}
        {activeTab === 'bookings' && <BookingCalendar clientId={clientId} />}
        {activeTab === 'roi' && <ClientRoiReport clientId={clientId} clientName={client.businessName} />}

        {activeTab === 'delivery' && (
          <div className="space-y-6">
            {/* Header */}
            <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-1">
              <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <PhoneCall className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                Missed calls, web chat and forms
              </h3>
              <p className="text-xs text-slate-500">
                Ways to answer people who tried to reach this client. Each one has to be set up on the server; use the test below to check.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {/* 1. Missed-Call SMS Text-Back */}
              <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-3 flex flex-col justify-between">
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-indigo-600 dark:text-indigo-400 flex items-center gap-1.5">
                      <Phone className="w-3.5 h-3.5" /> Missed call
                    </span>
                  </div>
                  <h4 className="font-semibold text-sm text-slate-900 dark:text-white">Text back after a missed call</h4>
                  <p className="text-xs text-slate-500">
                    Sends a text message when a call was not answered.
                  </p>
                  <div className="p-3 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 text-[12px] space-y-1">
                    <span className="text-slate-400 block font-semibold">Message</span>
                    <p className="italic text-slate-700 dark:text-slate-300">
                      "Hi! Sorry we missed your call at {client.businessName}. How can we help you today? Reply to this message to chat with our team."
                    </p>
                  </div>
                </div>

                <div className="text-[12px] text-slate-400 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <span>Address for your phone provider: <code>/api/delivery/missed-call</code></span>
                </div>
              </div>

              {/* 2. Web Chat Concierge Widget */}
              <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-3 flex flex-col justify-between">
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-purple-600 dark:text-purple-400 flex items-center gap-1.5">
                      <Code className="w-3.5 h-3.5" /> Website chat
                    </span>
                  </div>
                  <h4 className="font-semibold text-sm text-slate-900 dark:text-white">Chat on the client’s website</h4>
                  <p className="text-xs text-slate-500">
                    The AI answers visitors, using the {knowledgeCount} facts saved for this client.
                  </p>
                  <div className="p-3 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 text-[12px] space-y-1.5">
                    <span className="text-slate-400 block font-semibold">Code for the website</span>
                    <code className="text-[11px] font-mono text-indigo-600 dark:text-indigo-400 break-all block">
                      &lt;script src="https://cdn.prospera.ai/widget.js" data-client="{clientId}" defer&gt;&lt;/script&gt;
                    </code>
                    <button
                      onClick={() => {
                        navigator.clipboard.writeText(`<script src="https://cdn.prospera.ai/widget.js" data-client="${clientId}" defer></script>`);
                        setCopiedSnippet(true);
                        setTimeout(() => setCopiedSnippet(false), 2000);
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 mt-1"
                    >
                      {copiedSnippet ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                      {copiedSnippet ? 'Copied' : 'Copy code'}
                    </button>
                    <p className="text-[12px] text-slate-500 dark:text-slate-400">Open that address in your browser first. The chat only works if the file is really there.</p>
                  </div>
                </div>

                <div className="text-[12px] text-slate-400 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <span>Address: <code>/api/delivery/chat-message</code></span>
                </div>
              </div>

              {/* 3. After-Hours Form Intake */}
              <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-3 flex flex-col justify-between">
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5" /> Form after closing time
                    </span>
                  </div>
                  <h4 className="font-semibold text-sm text-slate-900 dark:text-white">Answer the next morning</h4>
                  <p className="text-xs text-slate-500">
                    Keeps night-time requests and puts them at the top of the list for 9:00 in the morning.
                  </p>
                  <div className="p-3 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 text-[12px] space-y-1">
                    <span className="text-slate-400 block font-semibold">When</span>
                    <p className="text-slate-700 dark:text-slate-300 font-medium">
                      09:00 AM - 10:00 AM local time{client.city ? ` (${client.city})` : ''}
                    </p>
                  </div>
                </div>

                <div className="text-[12px] text-slate-400 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <span>Address: <code>/api/delivery/after-hours</code></span>
                </div>
              </div>
            </div>

            {/* Delivery Adapter Simulator */}
            <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
                <div>
                  <h4 className="font-bold text-sm text-slate-900 dark:text-white flex items-center gap-2">
                    <Play className="w-4 h-4 text-emerald-600" />
                    Try it
                  </h4>
                  <p className="text-xs text-slate-500 mt-0.5">
                    This runs the real feature. A missed-call test sends a real text message if a phone provider is connected.
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setSimType('missed_call')}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition ${
                      simType === 'missed_call'
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Missed call
                  </button>
                  <button
                    onClick={() => setSimType('web_chat')}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition ${
                      simType === 'web_chat'
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Website chat
                  </button>
                  <button
                    onClick={() => setSimType('after_hours')}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition ${simType === 'after_hours' ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'}`}
                  >
                    Form after closing time
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-3">
                  {simType !== 'web_chat' && (
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                        Phone number that gets the text
                      </label>
                      <input
                        type="text"
                        value={simCallerPhone}
                        onChange={(e) => setSimCallerPhone(e.target.value)}
                        placeholder="+1 512 555 0100"
                        className="w-full text-xs px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl"
                      />
                    </div>
                  )}
                  {simType !== 'missed_call' && (
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                        What the visitor writes
                      </label>
                      <textarea
                        value={simChatMessage}
                        onChange={(e) => setSimChatMessage(e.target.value)}
                        rows={3}
                        className="w-full text-xs px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl"
                      />
                    </div>
                  )}

                  <button
                    disabled={simBusy || (simType !== 'web_chat' && !simCallerPhone.trim()) || (simType !== 'missed_call' && !simChatMessage.trim())}
                    onClick={async () => {
                      setSimBusy(true);
                      setSimResult(null);
                      try {
                        let res: any;
                        if (simType === 'missed_call') {
                          res = await apiClient.post('/api/delivery/missed-call', {
                            clientId,
                            callerPhone: simCallerPhone,
                            businessPhone: '+15125550000',
                            callSid: `sim_${Date.now()}`,
                            callDurationSeconds: 0,
                          });
                        } else if (simType === 'web_chat') {
                          res = await apiClient.post('/api/delivery/chat-message', {
                            clientId,
                            visitorId: `sim_${Date.now()}`,
                            messageText: simChatMessage,
                          });
                        } else {
                          res = await apiClient.post('/api/delivery/after-hours', {
                            clientId,
                            customerName: 'Simulator Visitor',
                            customerContact: simCallerPhone,
                            serviceRequested: 'Consultation',
                            notes: simChatMessage,
                          });
                        }
                        setSimResult(res);
                      } catch (err: any) {
                        setSimResult({ error: err?.message || 'The test failed.' });
                      } finally {
                        setSimBusy(false);
                      }
                    }}
                    className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl transition flex items-center gap-2 shadow-sm disabled:opacity-50"
                  >
                    {simBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                    Run the test
                  </button>
                </div>

                <div className="p-4 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 text-xs space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">Result</span>
                    {simResult && <span className={`text-[11px] font-bold ${simResult.error ? 'text-rose-600' : 'text-emerald-600'}`}>{simResult.error ? 'Failed' : 'Answer from the server'}</span>}
                  </div>
                  {simResult ? (
                    <pre className="p-3 bg-white dark:bg-slate-900 rounded-lg text-[12px] font-mono overflow-x-auto text-slate-800 dark:text-slate-200 border border-slate-100 dark:border-slate-800">
                      {JSON.stringify(simResult, null, 2)}
                    </pre>
                  ) : (
                    <p className="text-slate-400 py-6 text-center">
                      Run the test to see the result here.
                    </p>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'services' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Layers className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                Services
              </h3>

              <button
                onClick={() => setIsAddingService(!isAddingService)}
                className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 shadow-sm transition"
              >
                <Plus className="w-4 h-4" />
                Add a service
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
                      Name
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
                      Length in minutes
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
                      Price in USD (optional)
                    </label>
                    <input
                      type="number"
                      value={newServicePrice}
                      onChange={(e) => setNewServicePrice(e.target.value)}
                      placeholder="Empty if it varies"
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
                    placeholder="What the customer gets"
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
                    Save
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
                    <p className="text-[12px] text-slate-500 mt-0.5">
                      {svc.durationMinutes} min · {svc.price ? `${svc.currency || 'USD'} ${svc.price}` : 'Price on request'}
                    </p>
                  </div>

                  <button
                    onClick={() => handleDeleteService(svc.id)}
                    aria-label={`Remove ${svc.name}`}
                    title="Remove"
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
