import React from 'react';
import { X, ExternalLink, RefreshCw, CheckCircle2, AlertTriangle, Clock } from 'lucide-react';
import { NdwStatusResponse } from '../types/ndw';

interface NdwStatusModalProps {
  isOpen: boolean;
  onClose: () => void;
  status: NdwStatusResponse | null;
  isSyncing: boolean;
  onRefresh: () => void;
}

function fmtIso(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('nl-NL', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZone: 'Europe/Amsterdam',
  });
}

export const NdwStatusModal: React.FC<NdwStatusModalProps> = ({
  isOpen,
  onClose,
  status,
  isSyncing,
  onRefresh,
}) => {
  if (!isOpen) return null;

  const layersList = status
    ? [
        { key: 'situations', label: 'Situaties (actueel_beeld)', data: status.layers.situations },
        { key: 'bridges', label: 'Beweegbare bruggen (open & dicht)', data: status.layers.bridges },
        { key: 'traveltimes', label: 'Vertraging / Reistijden', data: status.layers.traveltimes },
        { key: 'speeds', label: 'Snelheden & Intensiteiten', data: status.layers.speeds },
        { key: 'drips', label: "DRIP's (VMS)", data: status.layers.drips },
        ...(status.layers.coverage
          ? [
              {
                key: 'coverage',
                label: 'Gemeten wegen (meetdekking)',
                data: status.layers.coverage,
              },
            ]
          : []),
      ]
    : [];

  const sourcesList = status ? Object.entries(status.sources) : [];
  const errorsList = status ? Object.entries(status.errors || {}) : [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#060e0a]/85 backdrop-blur-xs p-4 tabular-nums"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-[6px] shadow-2xl overflow-hidden flex flex-col max-h-[88vh] text-[var(--text-main)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 bg-[var(--bg-elevated)] border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
          <div>
            <h2 className="text-base font-bold tracking-tight text-[var(--text-main)]">
              NDW Open Data Feed-status (DATEX II v3)
            </h2>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              Actuele bronkoppelingen met opendata.ndw.nu · Ververst elke minuut
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onRefresh}
              disabled={isSyncing}
              className="px-2.5 py-1.5 rounded-[4px] bg-[var(--bg-main)] hover:bg-[var(--bg-card-hover)] border border-[var(--border-subtle)] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin text-[var(--accent-gold)]' : ''}`} />
              <span>Ververs</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-[4px] text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-card-hover)] cursor-pointer"
              aria-label="Sluit statusvenster"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="p-5 overflow-y-auto space-y-5 text-xs">
          {errorsList.length > 0 && (
            <div className="p-3 rounded-[4px] bg-[var(--status-crimson)]/10 border border-[var(--status-crimson)]/35 space-y-1">
              <div className="font-bold text-[var(--status-crimson)] flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" />
                <span>Actuele feed-waarschuwingen</span>
              </div>
              {errorsList.map(([k, msg]) => (
                <div key={k} className="font-mono text-[11px] text-[var(--text-main)]">
                  <strong>{k}:</strong> {msg}
                </div>
              ))}
            </div>
          )}

          {/* Kaartlagen overzicht */}
          <div className="space-y-2">
            <h3 className="text-xs font-bold text-[var(--text-muted)]">Kaartlagen</h3>
            <div className="border border-[var(--border-subtle)] rounded-[4px] overflow-hidden">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[var(--bg-main)] border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                    <th className="px-3 py-2 font-semibold">Laag</th>
                    <th className="px-3 py-2 font-semibold">Status</th>
                    <th className="px-3 py-2 font-semibold text-right">Heel NL</th>
                    <th className="px-3 py-2 font-semibold text-right">GM1708</th>
                    <th className="px-3 py-2 font-semibold text-right">NDW-publicatie</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]/70">
                  {layersList.map((row) => (
                    <tr key={row.key} className="hover:bg-[var(--bg-card-hover)]/60">
                      <td className="px-3 py-2 font-medium text-[var(--text-main)]">{row.label}</td>
                      <td className="px-3 py-2">
                        {row.data.ready ? (
                          <span className="inline-flex items-center gap-1 text-[var(--status-emerald)] font-semibold">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Gereed</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[var(--accent-gold)]">
                            <Clock className="w-3.5 h-3.5" />
                            <span>Laden…</span>
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-[var(--text-main)]">
                        {row.data.count.toLocaleString('nl-NL')}
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-bold text-[var(--status-blue)]">
                        {row.data.count_gm1708.toLocaleString('nl-NL')}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-[var(--text-muted)]">
                        {fmtIso(row.data.meta?.publication_time || row.data.updated)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Bronbestanden */}
          <div className="space-y-2">
            <h3 className="text-xs font-bold text-[var(--text-muted)]">NDW Bronbestanden (opendata.ndw.nu)</h3>
            <div className="border border-[var(--border-subtle)] rounded-[4px] overflow-hidden">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[var(--bg-main)] border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                    <th className="px-3 py-2 font-semibold">Bron</th>
                    <th className="px-3 py-2 font-semibold">Bestand</th>
                    <th className="px-3 py-2 font-semibold text-right">NDW gewijzigd</th>
                    <th className="px-3 py-2 font-semibold text-right">Opgehaald</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]/70">
                  {sourcesList.map(([key, src]) => (
                    <tr key={key} className="hover:bg-[var(--bg-card-hover)]/60">
                      <td className="px-3 py-1.5 font-mono text-[11px] text-[var(--accent-gold-bright)]">
                        {key}
                      </td>
                      <td className="px-3 py-1.5 font-mono text-[11px]">
                        <a
                          href={src.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[var(--status-blue)] hover:underline break-all"
                        >
                          {src.url.replace('https://opendata.ndw.nu/', '')}
                        </a>
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono text-[11px] text-[var(--text-main)] whitespace-nowrap">
                        {fmtIso(src.last_modified)}
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono text-[11px] text-[var(--text-muted)] whitespace-nowrap">
                        {fmtIso(src.fetched_at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
            <a
              href="/api/ndw/status.json"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[var(--accent-gold)] hover:underline font-mono"
            >
              <span>/api/ndw/status.json</span>
              <ExternalLink className="w-3 h-3" />
            </a>
            <a
              href="https://opendata.ndw.nu/"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[var(--status-blue)] hover:underline"
            >
              <span>NDW Open Data Portaal</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        </div>
      </div>
    </div>
  );
};
