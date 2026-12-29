{{{ if users.length }}}
{{{ each users }}}
{{{ if names }}}
<li class="plugin-calendar-response-name">
  <a href="{config.relative_path}/user/{./userslug}" title="{./respondedAtText}">{{buildAvatar(@value, "20px", true)}}<span>{./displayname}</span></a>
  {{{ if showTime }}}<span class="plugin-calendar-response-time" title="{./respondedAtText}">{./respondedAtShort}</span>{{{ end }}}
</li>
{{{ else }}}
<li>
  <a href="{config.relative_path}/user/{./userslug}" title="{./displayname}{{{ if ./respondedAtText }}} · {./respondedAtText}{{{ end }}}">{{buildAvatar(@value, "32px", true)}}</a>
</li>
{{{ end }}}
{{{ end }}}
{{{ else }}}
<li class="text-muted small">[[calendar:no_x_responses, [[calendar:response_{responseType}]]]]</li>
{{{ end }}}
