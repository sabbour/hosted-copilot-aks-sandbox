@echo off
set "COPILOT_MC_BASE_URL=http://localhost:7777/agents"
set "COPILOT_MC_ACCESS_TOKEN=eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiJzaGltLXBvYyIsInNjb3BlIjoiY29waWxvdCJ9."
gh copilot -- --experimental --cloud
