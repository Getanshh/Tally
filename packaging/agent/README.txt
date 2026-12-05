TallyBridge Agent
=================

The agent runs as the Windows service "TallyBridge Agent" (Local Service account). It connects out
to TallyBridge; no port on this computer is opened to the internet, and Tally's port (9000) is used
only on this computer.

Data folder:  C:\ProgramData\TallyBridge\agent   (only SYSTEM, Administrators and the service)
  agent.env        settings (restart the service after changing them)
  history.sqlite   the authoritative record of everything the agent did — back it up
  security.sqlite  paired devices, authenticators (sealed), permission policy
  agent.json, agent-key.json, data-key.json   identity and keys, sealed with Windows DPAPI
  logs\            service logs

Writing to Tally is OFF until an administrator sets TALLY_WRITE_ENABLED=true and lists the exact
company names in WRITE_ALLOWED_COMPANIES in agent.env.

From an administrator command prompt in the install folder:
  tallybridge-agent --pairing-code                 a new one-time code to pair an app
  tallybridge-agent --reset-authenticator <userId> clear someone's authenticator
  tallybridge-agent-service restart                restart the service

Uninstalling keeps the data folder. Delete it yourself only once you no longer need the history.
