# Release the local filter and static demo independently

The local filter runs on the user's device, while the static demo presents precomputed results from reviewed examples. Ship them as separate artifacts so a demo update does not require a new executable and visitors never need access to live inference. Record the filter, rules and model revisions behind each demo so its results remain traceable across independent releases.
