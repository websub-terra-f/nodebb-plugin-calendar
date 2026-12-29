<div class="plugin-calendar-cal d-flex flex-column gap-3">
  <h1 class="visually-hidden">Google Calendar</h1>
  {{{ if invalid }}}
  <div class="alert alert-warning mb-0">
    {{tx("calendar:google_invalid")}}
    <a href="{config.relative_path}/admin/plugins/calendar">{{tx("calendar:google_configure")}}</a>
  </div>
  {{{ end }}}
  {{{ if configured }}}
  <div id="calendar"></div>
  {{{ else }}}
  <div class="alert alert-info">
    {{tx("calendar:google_not_configured")}}
    {{{ if isAdmin }}}<a href="{config.relative_path}/admin/plugins/calendar">{{tx("calendar:google_configure")}}</a>{{{ end }}}
  </div>
  {{{ end }}}
</div>

{{{ if configured }}}
<div class="modal fade" id="plugin-calendar-google-event" tabindex="-1" aria-labelledby="plugin-calendar-google-event-title" aria-hidden="true">
  <div class="modal-dialog modal-dialog-scrollable">
    <div class="modal-content">
      <div class="modal-header">
        <h5 class="modal-title text-break" id="plugin-calendar-google-event-title" data-part="title"></h5>
        <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="{{tx("global:buttons.close")}}"></button>
      </div>
      <div class="modal-body d-flex flex-column gap-2">
        <div class="d-flex gap-2" data-row><i class="fa fa-fw fa-clock-o mt-1" aria-hidden="true"></i><span data-part="when"></span></div>
        <div class="d-flex gap-2" data-row><i class="fa fa-fw fa-location-arrow mt-1" aria-hidden="true"></i><span class="text-break" data-part="location"></span></div>
        <div class="d-flex gap-2" data-row><i class="fa fa-fw fa-info-circle mt-1" aria-hidden="true"></i><span class="text-break" style="white-space: pre-line;" data-part="description"></span></div>
      </div>
    </div>
  </div>
</div>
{{{ end }}}
