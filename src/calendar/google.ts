// Page module `forum/google-calendar` (plugin.json "modules"). The events come from
// the server (src/lib/googleCalendar.ts); everything in them is shown as text.
import { Calendar } from '@fullcalendar/core';
import type { CalendarOptions, EventApi } from '@fullcalendar/core';
import dayGridPlugin from '@fullcalendar/daygrid';
import timeGridPlugin from '@fullcalendar/timegrid';
import listPlugin from '@fullcalendar/list';
import allLocales from '@fullcalendar/core/locales-all';
import { translate } from 'translator';

import { alertError, emit, getHooks } from './globals';
import { getLang } from './locale';
import { disposeModal } from './modal';

const MODAL_ID = 'plugin-calendar-google-event';

let calendar: Calendar | null = null;
let modalEl: HTMLElement | null = null;

const destroy = (): void => {
  if (calendar) {
    calendar.destroy();
    calendar = null;
  }
  if (modalEl) {
    disposeModal(modalEl);
    modalEl = null;
  }
};

getHooks().then((hooks) => {
  hooks.on('action:ajaxify.start', destroy);
}, (err) => {
  // eslint-disable-next-line no-console
  console.error('[calendar] could not load hooks module', err);
});

// Google stores descriptions as text or simple HTML; keep the text and line breaks.
// A parsed document runs no scripts and loads nothing.
const plainText = (html: string): string => {
  const doc = new DOMParser().parseFromString(
    html.replace(/\r?\n/g, '<br>'),
    'text/html'
  );
  doc.querySelectorAll('script, style').forEach(el => el.remove());
  doc.querySelectorAll('br').forEach(el => el.replaceWith('\n'));
  doc.querySelectorAll('p, div, li').forEach(el => el.append('\n'));
  return (doc.body.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
};

const whenText = (event: EventApi): string => {
  const { start, end, allDay } = event;
  if (!start) {
    return '';
  }
  // FullCalendar's end is exclusive
  const last = end ? new Date(end.getTime() - (allDay ? 1 : 0)) : start;
  const sameDay = last.toDateString() === start.toDateString();
  const date: Intl.DateTimeFormatOptions = {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  };
  const time: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' };
  const lang = getLang();
  const format = (d: Date, options: Intl.DateTimeFormatOptions) => {
    try {
      return d.toLocaleString(lang, options);
    } catch (e) {
      return d.toLocaleString(undefined, options);
    }
  };
  const first = format(start, allDay ? date : { ...date, ...time });
  if (last.getTime() === start.getTime() || (allDay && sameDay)) {
    return first;
  }
  if (sameDay) {
    return `${first} – ${format(last, time)}`;
  }
  return `${first} – ${format(last, allDay ? date : { ...date, ...time })}`;
};

const showEvent = (event: EventApi): void => {
  if (!modalEl) {
    return;
  }
  const { location, description } = event.extendedProps as {
    location: string, description: string,
  };
  const fill = (part: string, text: string) => {
    const el = modalEl?.querySelector<HTMLElement>(`[data-part="${part}"]`);
    if (el) {
      el.textContent = text;
      el.closest('[data-row]')?.classList.toggle('d-none', !text);
    }
  };
  fill('title', event.title);
  fill('when', whenText(event));
  fill('location', location);
  fill('description', plainText(description));
  $(modalEl).modal('show');
};

export function init(): void {
  destroy();
  const calendarEl = document.getElementById('calendar');
  const modal = document.querySelector<HTMLElement>(`#content #${MODAL_ID}`);
  document.querySelectorAll(`body > #${MODAL_ID}`).forEach(el => el.remove());
  if (!calendarEl || !modal) {
    return; // not configured
  }
  // a child of <body>, to stack above Bootstrap's backdrop
  document.body.appendChild(modal);
  modalEl = modal;

  const narrow = window.matchMedia('(max-width: 575.98px)').matches;
  const views = narrow ? ['listMonth', 'dayGridMonth'] : ['dayGridMonth', 'timeGridWeek', 'listMonth'];
  const options: CalendarOptions = {
    plugins: [dayGridPlugin, timeGridPlugin, listPlugin],
    themeSystem: 'standard',
    locales: allLocales,
    locale: getLang(),
    timeZone: 'local',
    initialView: views[0],
    ...(narrow ? { height: 'auto' } : {}),
    headerToolbar: { left: 'prev,next today', center: 'title', right: views.join(',') },
    editable: false,
    dayMaxEvents: true,
    eventTimeFormat: { hour: '2-digit', minute: '2-digit' },
    events: (info, success, failure) => {
      emit('plugins.calendar.getGoogleEvents', {
        startDate: info.start.valueOf(),
        endDate: info.end.valueOf(),
      }).then(events => success(events), (err: Error) => {
        translate(err.message || '').then(message => alertError(message || err));
        failure(err);
      });
    },
    eventClick: ({ event, jsEvent }) => {
      jsEvent.preventDefault();
      showEvent(event);
    },
  };
  calendar = new Calendar(calendarEl, options);
  calendar.render();
}
