import { useTranslation } from 'react-i18next';
import {
  Archive,
  ArrowDown,
  CircleCheck,
  CircleDot,
  Clock,
  Flag,
  Image as ImageIcon,
  MessageSquare,
  Plus,
  RotateCcw,
  Siren,
  UserCheck,
  Wrench,
} from 'lucide-react';
import type {
  MaintenanceEventResponse,
  MaintenancePriority,
  MaintenanceRequestResponse,
  MaintenanceStatus,
} from '@bm/shared';
import { useFileSignedUrl } from '../../lib/api/maintenance';
import { getFileSignedUrl } from '../../lib/api/payments';
import { formatShortDate } from '../../lib/format';
import { useToast } from '../ui/Toast';

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
}

export function formatTimeDhaka(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const datePart = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka',
    day: 'numeric',
    month: 'short',
  }).format(d);
  const timePart = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Dhaka',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(d);
  return `${datePart}, ${timePart}`;
}

export function computeAgeInfo(createdAt: string, status: MaintenanceStatus, nowMs = Date.now()) {
  const createdMs = new Date(createdAt).getTime();
  const diffHours = Math.max(0, Math.floor((nowMs - createdMs) / (1000 * 60 * 60)));
  const diffDays = Math.floor(diffHours / 24);
  const isActive = status === 'open' || status === 'assigned' || status === 'in_progress';
  const isOld = isActive && diffDays >= 3;
  return { diffHours, diffDays, isOld };
}

export function RequestStatusBadge({ status, large }: { status: MaintenanceStatus; large?: boolean }) {
  const { t } = useTranslation();

  const config: Record<MaintenanceStatus, { tone: string; Icon: typeof CircleDot }> = {
    open: { tone: 'badge--info', Icon: CircleDot },
    assigned: { tone: 'badge--info', Icon: UserCheck },
    in_progress: { tone: 'badge--warning', Icon: Wrench },
    resolved: { tone: 'badge--success', Icon: CircleCheck },
    closed: { tone: 'badge--neutral', Icon: Archive },
  };

  const { tone, Icon } = config[status];

  return (
    <span className={`badge ${tone}${large ? ' badge--lg' : ''}`} data-testid="request-status-badge">
      <Icon aria-hidden="true" />
      <span>{t(`maintenance.status.${status}`)}</span>
    </span>
  );
}

export function PriorityTag({ priority }: { priority: MaintenancePriority }) {
  const { t } = useTranslation();

  if (priority === 'urgent') {
    return (
      <span className="prio prio--urgent">
        <Siren aria-hidden="true" />
        <span>{t('maintenance.priority.urgent')}</span>
      </span>
    );
  }
  if (priority === 'normal') {
    return (
      <span className="prio prio--normal">
        <Flag aria-hidden="true" />
        <span>{t('maintenance.priority.normal')}</span>
      </span>
    );
  }
  return (
    <span className="prio">
      <ArrowDown aria-hidden="true" />
      <span>{t('maintenance.priority.low')}</span>
    </span>
  );
}

export function AgeTag({
  createdAt,
  resolvedAt,
  closedAt,
  updatedAt,
  status,
  long = false,
}: {
  createdAt: string;
  resolvedAt?: string | null;
  closedAt?: string | null;
  updatedAt?: string;
  status: MaintenanceStatus;
  long?: boolean;
}) {
  const { t } = useTranslation();
  const { diffHours, diffDays, isOld } = computeAgeInfo(createdAt, status);

  if (status === 'resolved' || status === 'closed') {
    const targetDate =
      status === 'resolved' ? (resolvedAt ?? updatedAt ?? createdAt) : (closedAt ?? updatedAt ?? createdAt);
    return (
      <span className="age">
        <span>{formatShortDate(targetDate)}</span>
      </span>
    );
  }

  let label: string;
  if (long) {
    label =
      diffDays >= 1
        ? t('maintenance.ageOld', { count: diffDays })
        : diffHours >= 1
          ? t('maintenance.ageHoursOld', { count: diffHours })
          : t('maintenance.ageJustNow');
  } else {
    label =
      diffDays >= 1
        ? t('maintenance.ageDays', { count: diffDays })
        : t('maintenance.ageHours', { count: Math.max(1, diffHours) });
  }

  return (
    <span className={`age${isOld ? ' age--old' : ''}`}>
      <Clock className="i-sm" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export function MaintenancePhotoThumb({ fileId, index }: { fileId: string; index: number }) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const { data, isPending, isError } = useFileSignedUrl(fileId, 'thumb');

  const handleOpen = async () => {
    try {
      const res = await getFileSignedUrl(fileId, 'original');
      window.open(res.url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('status.error'), 'error');
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleOpen()}
      aria-label={t('maintenance.openPhotoAria', { index: index + 1 })}
      className="thumb cursor-pointer p-0 border border-border"
    >
      {isPending ? (
        <span data-skeleton aria-busy="true" className="ph w-full h-full">
          {t('status.loading')}
        </span>
      ) : isError || !data?.url ? (
        <span className="ph w-full h-full">{t('maintenance.photoUnavailable')}</span>
      ) : (
        <img src={data.url} alt={t('maintenance.photoAlt', { index: index + 1 })} />
      )}
    </button>
  );
}

export function MaintenanceTimeline({
  events,
  photoCount = 0,
  newEventIds,
}: {
  events: MaintenanceEventResponse[];
  photoCount?: number;
  newEventIds?: Set<string>;
}) {
  const { t } = useTranslation();

  return (
    <div className="timeline">
      {events.map((ev) => {
        const isNew = newEventIds?.has(ev.id) ?? false;
        let dotClass = 'tl-dot';
        let Icon = MessageSquare;
        let title = ev.actor.fullName;

        if (ev.kind === 'created') {
          dotClass = 'tl-dot tl-dot--accent';
          Icon = Plus;
          title = t('maintenance.openedBy', { name: ev.actor.fullName });
        } else if (ev.kind === 'assigned') {
          Icon = UserCheck;
          title = ev.body || t('maintenance.assignedEvent');
        } else if (ev.kind === 'status') {
          if (ev.toStatus === 'in_progress') {
            dotClass = 'tl-dot tl-dot--warning';
            Icon = Wrench;
          } else if (ev.toStatus === 'resolved') {
            dotClass = 'tl-dot tl-dot--success';
            Icon = CircleCheck;
          } else if (ev.toStatus === 'closed') {
            dotClass = 'tl-dot';
            Icon = Archive;
          } else if (ev.toStatus === 'open') {
            dotClass = 'tl-dot tl-dot--accent';
            Icon = RotateCcw;
          }
          title = ev.toStatus
            ? t('maintenance.statusChanged', { status: t(`maintenance.status.${ev.toStatus}`) })
            : t('maintenance.statusChanged', { status: '' });
        } else if (ev.kind === 'photo') {
          Icon = ImageIcon;
          title = t('maintenance.photoAdded', { name: ev.actor.fullName });
        }

        const timeLabel = formatTimeDhaka(ev.createdAt);
        const metaParts = [timeLabel];
        if (ev.kind === 'created' && photoCount > 0) {
          metaParts.push(t('maintenance.photosCount', { count: photoCount }));
        }
        if (ev.kind === 'status' || ev.kind === 'assigned') {
          const actorLabel =
            ev.body === 'Closed automatically after 7 days'
              ? t('maintenance.systemActor')
              : ev.actor.fullName;
          metaParts.push(actorLabel);
        }

        return (
          <div
            key={ev.id}
            className={`tl-item${isNew ? ' is-new' : ''}`}
            data-testid={`timeline-event-${ev.kind}`}
          >
            <span className={dotClass} aria-hidden="true">
              <Icon />
            </span>
            <div className="tl-body">
              <span className="tl-title">{title}</span>
              {ev.kind === 'comment' && ev.body && <p className="tl-comment">{ev.body}</p>}
              {ev.kind === 'status' && ev.body && <p className="tl-comment">{ev.body}</p>}
              <span className="tl-meta">{metaParts.join(' · ')}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export interface RequestCardProps {
  request: MaintenanceRequestResponse;
  variant?: 'board' | 'row';
  selected?: boolean;
  highlighted?: boolean;
  onSelect: (id: string) => void;
}

export function RequestCard({
  request,
  variant = 'board',
  selected = false,
  highlighted = false,
  onSelect,
}: RequestCardProps) {
  const { t } = useTranslation();
  const categoryLabel = t(`maintenance.category.${request.category}`);
  const locationLabel = request.unitLabel
    ? `${request.buildingName} ${request.unitLabel}`
    : request.buildingName;
  const metaText = `${locationLabel} · ${categoryLabel}`;

  if (variant === 'row') {
    const rowMeta = request.assignee
      ? `${locationLabel} · ${request.assignee.fullName}`
      : request.status === 'open'
        ? `${locationLabel} · ${t('maintenance.unassigned')}`
        : metaText;

    return (
      <button
        type="button"
        data-allow-wrap
        data-testid={`request-row-${request.id}`}
        onClick={() => onSelect(request.id)}
        className={`req-row cursor-pointer${highlighted ? ' is-changed' : ''}`}
        aria-current={selected ? 'true' : undefined}
      >
        <span className="req-row__top">
          <span className="list-row__title text-sm text-fg">{request.title}</span>
          <RequestStatusBadge status={request.status} />
        </span>
        <span className="req-row__meta">
          <span className="list-row__meta truncate min-w-0" title={rowMeta}>
            {rowMeta}
          </span>
          <span className="row shrink-0">
            {request.priority === 'urgent' && <PriorityTag priority="urgent" />}
            <AgeTag
              createdAt={request.createdAt}
              resolvedAt={request.resolvedAt}
              closedAt={request.closedAt}
              updatedAt={request.updatedAt}
              status={request.status}
            />
          </span>
        </span>
      </button>
    );
  }

  return (
    <button
      type="button"
      data-allow-wrap
      data-testid={`request-card-${request.id}`}
      onClick={() => onSelect(request.id)}
      className={`req-card w-full cursor-pointer${highlighted ? ' is-changed' : ''}`}
      aria-current={selected ? 'true' : undefined}
    >
      <span className="req-card__title text-fg">{request.title}</span>
      <span className="req-card__meta">
        <span className="truncate min-w-0" title={metaText}>
          {metaText}
        </span>
        <AgeTag
          createdAt={request.createdAt}
          resolvedAt={request.resolvedAt}
          closedAt={request.closedAt}
          updatedAt={request.updatedAt}
          status={request.status}
        />
      </span>
      {request.status === 'resolved' && request.canReopenUntil ? (
        <span className="t-xs muted">
          {t('maintenance.autoClosesOn', { date: formatShortDate(request.canReopenUntil) })}
        </span>
      ) : (
        <span className="row-between">
          <PriorityTag priority={request.priority} />
          {request.assignee && (
            <span className="avatar avatar--sm" title={request.assignee.fullName}>
              {getInitials(request.assignee.fullName)}
            </span>
          )}
        </span>
      )}
    </button>
  );
}
