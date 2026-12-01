import React from 'react';
import { X, MapPin, Clock, Gauge, ArrowRightLeft, Radio } from 'lucide-react';
import {
  SITUATION_CATEGORY_MAP,
  SelectedNdwItem,
} from '../types/ndw';

interface NdwDetailDrawerProps {
  item: SelectedNdwItem | null;
  onClose: () => void;
}

function formatDateTimeNL(iso: string | null): string {
  if (!iso) return 'Onbekend';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('nl-NL', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Amsterdam',
  });
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  if (m <= 0) return `${s} sec`;
  return s > 0 ? `${m} min ${s} sec` : `${m} min`;
}

export const NdwDetailDrawer: React.FC<NdwDetailDrawerProps> = ({ item, onClose }) => {
  if (!item) return null;
  const p = item.properties;

  const headerMeta = (() => {
    switch (p.layer) {
      case 'situations': {
        const cat = SITUATION_CATEGORY_MAP[p.category];
        return {
          kicker: `NDW Situatie · ${cat.label}`,
          title: p.title,
          color: cat.color,
        };
      }
      case 'bridges':
        return {
          kicker:
            p.state === 'active'
              ? 'Beweegbare brug · Open (weg dicht)'
              : p.state === 'upcoming'
              ? 'Beweegbare brug · Opening gepland'
              : 'Beweegbare brug · Dicht (weg vrij)',
          title: p.title,
          color:
            p.state === 'active' ? '#38bdf8' : p.state === 'upcoming' ? '#fbbf24' : '#10b981',
        };
      case 'coverage':
        return {
          kicker:
            p.kind === 'traveltime_route'
              ? 'NDW Meetdekking · Gemeten traject'
              : 'NDW Meetdekking · Snelheids-/telpunt',
          title: p.name.replace(/_/g, ' '),
          color: '#2dd4bf',
        };
      case 'traveltimes':
        return {
          kicker: p.delayed ? 'Reistijdvertraging' : 'Reistijdtraject (normaal)',
          title: p.name.replace(/_/g, ' '),
          color: p.ratio >= 3 ? '#ef4444' : p.ratio >= 2 ? '#e34a33' : p.ratio >= 1.5 ? '#fdae61' : '#10b981',
        };
      case 'speeds':
        return {
          kicker: 'NDW Meetpunt · Snelheid & Intensiteit',
          title: p.name,
          color:
            p.speed_kmh === null
              ? '#60756a'
              : p.speed_kmh < 30
              ? '#d73027'
              : p.speed_kmh < 50
              ? '#fc8d59'
              : p.speed_kmh < 70
              ? '#fee08b'
              : p.speed_kmh < 90
              ? '#91cf60'
              : '#1a9850',
        };
      case 'drips':
        return {
          kicker: p.has_display
            ? p.has_text
              ? 'DRIP · Actieve tekstweergave'
              : 'DRIP · Actief grafisch paneel'
            : 'DRIP · Geen actieve weergave',
          title: p.name,
          color: '#f59e0b',
        };
    }
  })();

  return (
    <aside className="fixed right-3 top-14 sm:top-16 bottom-10 w-[calc(100vw-1.5rem)] sm:w-[360px] z-30 bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-[5px] shadow-2xl flex flex-col overflow-hidden text-[var(--text-main)] tabular-nums">
      {/* Header */}
      <div className="px-4 py-3 bg-[var(--bg-elevated)] border-b border-[var(--border-subtle)] flex items-start justify-between gap-2 shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[11px] font-semibold">
            <span
              className="w-2.5 h-2.5 rounded-full shrink-0"
              style={{ backgroundColor: headerMeta.color }}
            />
            <span className="text-[var(--text-muted)] truncate">{headerMeta.kicker}</span>
          </div>
          <h2 className="text-sm font-bold text-[var(--text-main)] mt-1 leading-snug break-words">
            {headerMeta.title}
          </h2>
          <div className="text-[11px] text-[var(--text-dim)] mt-0.5 flex items-center gap-1.5">
            <span>{p.in_gm1708 ? 'Binnen Gemeente Steenwijkerland (GM1708)' : 'Buiten gemeentegrens GM1708'}</span>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded-[4px] text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-card-hover)] transition-colors cursor-pointer shrink-0"
          aria-label="Sluit details"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
        {p.layer === 'situations' && (
          <>
            {p.description && (
              <div className="p-3 rounded-[4px] bg-[var(--bg-main)] border border-[var(--border-subtle)] text-[var(--text-main)] leading-relaxed">
                {p.description}
              </div>
            )}

            <dl className="divide-y divide-[var(--border-subtle)]/70">
              {p.road && (
                <div className="py-2 flex items-center justify-between gap-3">
                  <dt className="text-[var(--text-muted)]">Wegnummer / locatie</dt>
                  <dd className="font-mono font-bold text-[var(--accent-gold-bright)]">{p.road}</dd>
                </div>
              )}
              {p.speed_limit_kmh !== null && (
                <div className="py-2 flex items-center justify-between gap-3">
                  <dt className="text-[var(--text-muted)]">Tijdelijke maximumsnelheid</dt>
                  <dd className="font-mono font-bold text-[var(--status-emerald)]">
                    {p.speed_limit_kmh} km/u
                  </dd>
                </div>
              )}
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-[var(--text-muted)]">DATEX II type</dt>
                <dd className="font-mono text-[var(--text-main)] text-[11px]">{p.record_type}</dd>
              </div>
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Starttijd</dt>
                <dd className="font-mono text-[var(--text-main)]">{formatDateTimeNL(p.start_time)}</dd>
              </div>
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Eindtijd</dt>
                <dd className="font-mono text-[var(--text-main)]">
                  {p.end_time ? formatDateTimeNL(p.end_time) : 'Onbekend / doorlopend'}
                  {p.overrunning ? ' (loopt uit)' : ''}
                </dd>
              </div>
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Bronorganisatie</dt>
                <dd className="text-[var(--text-main)] text-right">{p.source}</dd>
              </div>
            </dl>
          </>
        )}

        {p.layer === 'bridges' && (
          <>
            {/* 24 uur / Week / Maand sluitingsstatistieken (weg dicht voor scheepvaart) */}
            <div className="rounded-[4px] bg-[var(--bg-main)] border border-[var(--border-subtle)] overflow-hidden">
              <div className="px-3 py-2 bg-[var(--bg-elevated)] border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-[var(--text-main)]">
                  Brugsluitingen voor wegverkeer
                </span>
                <span className="text-[10px] font-mono text-[var(--text-dim)]">
                  {p.ndw_connected
                    ? p.stats.observed_days > 0
                      ? `${p.stats.observed_days}d log`
                      : 'NDW live'
                    : 'Geen NDW-feed'}
                </span>
              </div>
              {p.ndw_connected ? (
                <table className="w-full text-left border-collapse text-[11px] font-mono">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)]/80 text-[10px] text-[var(--text-muted)]">
                      <th className="py-1.5 px-2.5 font-sans font-semibold">Periode</th>
                      <th className="py-1.5 px-2 text-right font-sans font-semibold">Aantal×</th>
                      <th className="py-1.5 px-2 text-right font-sans font-semibold">Gem. duur</th>
                      <th className="py-1.5 px-2.5 text-right font-sans font-semibold">Totaal</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]/60">
                    {(
                      [
                        { label: '24 uur', data: p.stats.h24 },
                        { label: 'Per week (7d)', data: p.stats.week },
                        { label: 'Per maand (30d)', data: p.stats.month },
                      ] as const
                    ).map((row) => (
                      <tr key={row.label}>
                        <td className="py-1.5 px-2.5 font-sans text-[var(--text-main)]">
                          {row.label}
                        </td>
                        <td className="py-1.5 px-2 text-right font-bold text-[var(--accent-gold-bright)]">
                          {row.data.count}×
                        </td>
                        <td className="py-1.5 px-2 text-right text-[var(--text-main)]">
                          {row.data.avg_duration_min !== null
                            ? `${row.data.avg_duration_min.toFixed(1).replace('.', ',')} min`
                            : '—'}
                        </td>
                        <td className="py-1.5 px-2.5 text-right text-[var(--text-muted)]">
                          {row.data.total_duration_min > 0
                            ? `${row.data.total_duration_min.toFixed(0)} min`
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div className="p-3 text-[11px] text-[var(--text-muted)] leading-relaxed">
                  Deze beweegbare brug uit de officiële PDOK BGT-registratie levert momenteel geen
                  brugopeningsmeldingen aan de landelijke NDW-feed. Zodra een opening via NDW wordt
                  gemeld, worden de 24u-, week- en maandgemiddelden automatisch bijgehouden.
                </div>
              )}
            </div>

            <dl className="divide-y divide-[var(--border-subtle)]/70">
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Huidige status</dt>
                <dd
                  className={`font-semibold ${
                    p.state === 'active'
                      ? 'text-[var(--status-blue)]'
                      : p.state === 'upcoming'
                      ? 'text-[var(--accent-gold-bright)]'
                      : 'text-[var(--status-emerald)]'
                  }`}
                >
                  {p.state === 'active'
                    ? 'Brug open (weg dicht)'
                    : p.state === 'upcoming'
                    ? 'Opening gepland (<3u)'
                    : 'Brug dicht (weg vrij)'}
                </dd>
              </div>
              {p.road && (
                <div className="py-2 flex items-center justify-between gap-3">
                  <dt className="text-[var(--text-muted)]">Weg / verbinding</dt>
                  <dd className="font-mono text-[var(--accent-gold-bright)] font-semibold text-right">
                    {p.road}
                  </dd>
                </div>
              )}
              {p.authority && (
                <div className="py-2 flex items-center justify-between gap-3">
                  <dt className="text-[var(--text-muted)]">Beheerder</dt>
                  <dd className="text-[var(--text-main)] text-right">{p.authority}</dd>
                </div>
              )}
              {p.state !== 'closed' && (
                <>
                  <div className="py-2 flex items-center justify-between gap-3">
                    <dt className="text-[var(--text-muted)]">Start opening</dt>
                    <dd className="font-mono text-[var(--text-main)]">
                      {formatDateTimeNL(p.start_time)}
                    </dd>
                  </div>
                  <div className="py-2 flex items-center justify-between gap-3">
                    <dt className="text-[var(--text-muted)]">Verwacht dicht</dt>
                    <dd className="font-mono text-[var(--text-main)]">
                      {formatDateTimeNL(p.end_time)}
                    </dd>
                  </div>
                </>
              )}
              {p.duration_min !== null && p.state !== 'closed' && (
                <div className="py-2 flex items-center justify-between gap-3">
                  <dt className="text-[var(--text-muted)]">Huidige / geplande duur</dt>
                  <dd className="font-mono text-[var(--text-main)]">{p.duration_min} minuten</dd>
                </div>
              )}
              {p.last_opening_at && (
                <div className="py-2 flex items-center justify-between gap-3">
                  <dt className="text-[var(--text-muted)]">Laatste geregistreerde opening</dt>
                  <dd className="font-mono text-[var(--text-main)]">
                    {formatDateTimeNL(p.last_opening_at)}
                  </dd>
                </div>
              )}
              {p.next_opening_at && (
                <div className="py-2 flex items-center justify-between gap-3">
                  <dt className="text-[var(--text-muted)]">Volgende geplande opening</dt>
                  <dd className="font-mono text-[var(--accent-gold-bright)]">
                    {formatDateTimeNL(p.next_opening_at)}
                  </dd>
                </div>
              )}
              {p.ris_code && (
                <div className="py-2 flex items-center justify-between gap-3">
                  <dt className="text-[var(--text-muted)]">RIS / ISRS-code</dt>
                  <dd className="font-mono text-[11px] text-[var(--text-muted)]">{p.ris_code}</dd>
                </div>
              )}
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Bron</dt>
                <dd className="text-[var(--text-main)] text-right">{p.source}</dd>
              </div>
            </dl>
          </>
        )}

        {p.layer === 'coverage' && (
          <>
            <div className="p-3 rounded-[4px] bg-[var(--bg-main)] border border-[var(--border-subtle)] text-[var(--text-muted)] leading-relaxed">
              Dit wegvak valt binnen de actieve NDW-meetdekking. Alleen wegen en meetpunten in deze
              laag kunnen op de kaart oplichten bij een afwijking of vertraging.
            </div>

            <dl className="divide-y divide-[var(--border-subtle)]/70">
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Meettype</dt>
                <dd className="font-semibold text-[#2dd4bf]">
                  {p.kind === 'traveltime_route'
                    ? 'NDW Reistijdtraject'
                    : 'NDW Snelheids- & Intensiteitspunt'}
                </dd>
              </div>
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Weg</dt>
                <dd className="font-mono font-bold text-[var(--accent-gold-bright)]">{p.road}</dd>
              </div>
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Actuele meetstatus</dt>
                <dd
                  className={`font-semibold ${
                    p.has_deviation
                      ? 'text-[var(--accent-gold-bright)]'
                      : p.has_live_data
                      ? 'text-[var(--status-emerald)]'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  {p.has_deviation
                    ? 'Afwijking actief'
                    : p.has_live_data
                    ? 'Live gemeten · geen afwijking'
                    : 'Geconfigureerd · geen recente passage'}
                </dd>
              </div>
              {p.length_m !== null && (
                <div className="py-2 flex items-center justify-between gap-3">
                  <dt className="text-[var(--text-muted)]">Trajectlengte</dt>
                  <dd className="font-mono text-[var(--text-main)]">
                    {p.length_m >= 1000
                      ? `${(p.length_m / 1000).toFixed(2).replace('.', ',')} km`
                      : `${p.length_m} m`}
                  </dd>
                </div>
              )}
              {p.lanes !== null && (
                <div className="py-2 flex items-center justify-between gap-3">
                  <dt className="text-[var(--text-muted)]">Rijstroken</dt>
                  <dd className="font-mono text-[var(--text-main)]">{p.lanes}</dd>
                </div>
              )}
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Apparatuur / bron</dt>
                <dd className="font-mono text-[var(--text-main)]">{p.equipment}</dd>
              </div>
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Meetlocatie ID</dt>
                <dd className="font-mono text-[10px] text-[var(--text-dim)]">{p.id}</dd>
              </div>
            </dl>
          </>
        )}

        {p.layer === 'traveltimes' && (
          <>
            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-3 rounded-[4px] bg-[var(--bg-main)] border border-[var(--border-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)] flex items-center gap-1">
                  <Clock className="w-3 h-3 text-[var(--accent-gold)]" />
                  <span>Actuele reistijd</span>
                </div>
                <div className="text-base font-mono font-bold text-[var(--text-main)] mt-1">
                  {formatDuration(p.duration_s)}
                </div>
                <div className="text-[10px] font-mono text-[var(--text-dim)] mt-0.5">
                  Normaal: {formatDuration(p.normal_s)}
                </div>
              </div>

              <div className="p-3 rounded-[4px] bg-[var(--bg-main)] border border-[var(--border-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)] flex items-center gap-1">
                  <ArrowRightLeft className="w-3 h-3 text-[#e34a33]" />
                  <span>Vertragingsfactor</span>
                </div>
                <div
                  className="text-base font-mono font-bold mt-1"
                  style={{ color: headerMeta.color }}
                >
                  {p.ratio.toFixed(1).replace('.', ',')}×
                </div>
                <div className="text-[10px] font-mono text-[var(--text-dim)] mt-0.5">
                  +{formatDuration(p.delay_s)} extra
                </div>
              </div>
            </div>

            <dl className="divide-y divide-[var(--border-subtle)]/70">
              {p.length_m !== null && (
                <div className="py-2 flex items-center justify-between gap-3">
                  <dt className="text-[var(--text-muted)]">Trajectlengte</dt>
                  <dd className="font-mono text-[var(--text-main)]">
                    {p.length_m >= 1000
                      ? `${(p.length_m / 1000).toFixed(2).replace('.', ',')} km`
                      : `${p.length_m} m`}
                  </dd>
                </div>
              )}
              {p.speed_kmh !== null && (
                <div className="py-2 flex items-center justify-between gap-3">
                  <dt className="text-[var(--text-muted)]">Gemiddelde snelheid</dt>
                  <dd className="font-mono text-[var(--text-main)]">{p.speed_kmh} km/u</dd>
                </div>
              )}
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Meetmoment</dt>
                <dd className="font-mono text-[var(--text-main)]">{formatDateTimeNL(p.measured_at)}</dd>
              </div>
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Meetlocatie ID</dt>
                <dd className="font-mono text-[10px] text-[var(--text-dim)]">{p.id}</dd>
              </div>
            </dl>
          </>
        )}

        {p.layer === 'speeds' && (
          <>
            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-3 rounded-[4px] bg-[var(--bg-main)] border border-[var(--border-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)] flex items-center gap-1">
                  <Gauge className="w-3 h-3 text-[var(--status-emerald)]" />
                  <span>Gem. snelheid</span>
                </div>
                <div
                  className="text-lg font-mono font-bold mt-1"
                  style={{ color: headerMeta.color }}
                >
                  {p.speed_kmh !== null ? `${p.speed_kmh} km/u` : 'Geen passage'}
                </div>
              </div>

              <div className="p-3 rounded-[4px] bg-[var(--bg-main)] border border-[var(--border-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)] flex items-center gap-1">
                  <Radio className="w-3 h-3 text-[var(--accent-gold)]" />
                  <span>Verkeersintensiteit</span>
                </div>
                <div className="text-lg font-mono font-bold text-[var(--accent-gold-bright)] mt-1">
                  {p.flow_vph !== null ? `${p.flow_vph.toLocaleString('nl-NL')}` : '—'}
                </div>
                <div className="text-[10px] text-[var(--text-dim)]">voertuigen / uur</div>
              </div>
            </div>

            <dl className="divide-y divide-[var(--border-subtle)]/70">
              {p.lanes !== null && (
                <div className="py-2 flex items-center justify-between gap-3">
                  <dt className="text-[var(--text-muted)]">Aantal rijstroken</dt>
                  <dd className="font-mono text-[var(--text-main)]">{p.lanes}</dd>
                </div>
              )}
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Sensortype</dt>
                <dd className="font-mono text-[var(--text-main)]">{p.equipment}</dd>
              </div>
              {p.bearing !== null && (
                <div className="py-2 flex items-center justify-between gap-3">
                  <dt className="text-[var(--text-muted)]">Rijrichting</dt>
                  <dd className="font-mono text-[var(--text-main)]">{p.bearing}°</dd>
                </div>
              )}
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Meetmoment</dt>
                <dd className="font-mono text-[var(--text-main)]">{formatDateTimeNL(p.measured_at)}</dd>
              </div>
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Meetlocatie ID</dt>
                <dd className="font-mono text-[10px] text-[var(--text-dim)]">{p.id}</dd>
              </div>
            </dl>
          </>
        )}

        {p.layer === 'drips' && (
          <>
            {/* Realistisch DRIP LED matrix bord */}
            <div className="p-3.5 rounded-[4px] bg-[#040806] border-2 border-[#2a4a38] shadow-inner space-y-1">
              <div className="text-[9px] font-mono uppercase tracking-wider text-[var(--text-dim)] pb-1 border-b border-[#1b3829]/70 flex items-center justify-between">
                <span>DRIP Paneelweergave</span>
                <span>{p.working_status}</span>
              </div>
              {p.has_text && (
                <div className="pt-1.5 space-y-1 font-mono text-sm font-bold tracking-wide text-[#fbbf24]">
                  {p.lines.map((line, i) => (
                    <div key={i} className="leading-snug">
                      {line}
                    </div>
                  ))}
                </div>
              )}
              {p.has_image && (
                <div className="pt-1.5 flex justify-center">
                  <img
                    src={`/api/ndw/drip-image/${encodeURIComponent(p.id)}`}
                    alt={`Actueel DRIP-beeld ${p.name}`}
                    className="max-w-full h-auto rounded-[2px] border border-[#1b3829] bg-black"
                    loading="lazy"
                  />
                </div>
              )}
              {!p.has_text && !p.has_image && (
                <div className="py-3 text-center font-mono text-xs text-[var(--text-dim)]">
                  (Paneel is leeg of uitgeschakeld)
                </div>
              )}
              {p.pictogram && (
                <div className="pt-1.5 text-[10px] font-mono text-[var(--status-blue)] border-t border-[#1b3829]/70">
                  Pictogram: {p.pictogram}
                </div>
              )}
            </div>

            <dl className="divide-y divide-[var(--border-subtle)]/70">
              {p.bearing !== null && (
                <div className="py-2 flex items-center justify-between gap-3">
                  <dt className="text-[var(--text-muted)]">Kijkrichting</dt>
                  <dd className="font-mono text-[var(--text-main)]">{p.bearing}°</dd>
                </div>
              )}
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Laatst bijgewerkt</dt>
                <dd className="font-mono text-[var(--text-main)]">{formatDateTimeNL(p.updated_at)}</dd>
              </div>
              <div className="py-2 flex items-center justify-between gap-3">
                <dt className="text-[var(--text-muted)]">Controller ID</dt>
                <dd className="font-mono text-[10px] text-[var(--text-dim)] truncate max-w-[190px]">
                  {p.id}
                </dd>
              </div>
            </dl>
          </>
        )}

        <div className="pt-2 border-t border-[var(--border-subtle)]/70 flex items-center justify-between text-[10px] font-mono text-[var(--text-dim)]">
          <span className="flex items-center gap-1">
            <MapPin className="w-3 h-3" />
            <span>
              {item.lngLat[1].toFixed(5)}, {item.lngLat[0].toFixed(5)}
            </span>
          </span>
          <span>NDW DATEX II v3</span>
        </div>
      </div>
    </aside>
  );
};
