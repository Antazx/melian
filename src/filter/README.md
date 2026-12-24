# Local filter entry point

The PR build bundles `index.ts` with the pinned Bun runtime. Its no-argument
smoke scenario must use a synthetic urgent payment SMS and print only the
fixed alert “Posible fraude” followed by a newline. Keep policy and event
validation in `filter.ts` for the critical line check. No real account,
remote content, installed model or agent is needed for this path.
