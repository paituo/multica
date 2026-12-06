package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/pkg/protocol"
)

// TestPriorBranchBriefingNamesBranchAndDoesNotForceCheckout pins the two
// properties that make the block safe: it names the branch (otherwise the run
// still has to guess), and it tells the run NOT to check the branch out (the
// branch may hold unrelated work, and the daemon has already prepared a
// starting point).
func TestPriorBranchBriefingNamesBranchAndDoesNotForceCheckout(t *testing.T) {
	const branch = "agent/agent/ework-148"
	block := priorBranchBriefing(branch)

	if !strings.Contains(block, "`"+branch+"`") {
		t.Fatalf("briefing does not name the branch:\n%s", block)
	}
	if !strings.Contains(block, "git checkout "+branch) {
		t.Fatalf("briefing does not give the checkout command:\n%s", block)
	}
	if !strings.Contains(block, "repo checkout --ref "+branch) {
		t.Fatalf("briefing does not give the repo-checkout path:\n%s", block)
	}
	if !strings.Contains(block, "do not check it out") {
		t.Fatalf("briefing does not warn against unrelated checkouts:\n%s", block)
	}
}

// TestClaimTask_PriorBranchReachesInstructionsAcrossAgents is the end-to-end
// shape: the previous completed run on the issue belongs to ANOTHER agent, so
// the per-agent resume path cannot describe it. The branch must still reach
// this run — as prompt text, since a wire field would require a daemon change.
func TestClaimTask_PriorBranchReachesInstructionsAcrossAgents(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}

	ctx := context.Background()
	rt := createClaimReclaimRuntime(t, ctx, "Prior branch rt")
	devAgent, issueID := createClaimReclaimAgentAndIssue(t, ctx, rt, "Prior branch dev")
	testerAgent := dbfx.Agent(t, "Prior branch tester", rt)

	const branch = "agent/agent/ework-148"
	priorTaskID := seedQueuedIssueTask(t, ctx, devAgent, rt, issueID)
	dbfx.Exec(t, `
		UPDATE agent_task_queue
		SET status = 'completed', branch_name = $2, completed_at = now()
		WHERE id = $1
	`, priorTaskID, branch)

	taskID := seedQueuedIssueTask(t, ctx, testerAgent, rt, issueID)

	resp := claimInstructionsForTask(t, rt, taskID, protocol.DaemonCapabilityLocalWorktreeV1)
	if !strings.Contains(resp, branch) {
		t.Fatalf("claimed instructions do not carry the previous branch %q:\n%s", branch, resp)
	}
	if !strings.Contains(resp, "Previous run on this issue") {
		t.Fatalf("claimed instructions do not carry the handoff block:\n%s", resp)
	}
}

// TestClaimTask_PriorBranchRequiresCapability keeps the block off daemons that
// cannot record a branch at all: without local-worktree-v1 the server would be
// pointing at a branch that no run ever reported.
func TestClaimTask_PriorBranchRequiresCapability(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}

	ctx := context.Background()
	rt := createClaimReclaimRuntime(t, ctx, "Prior branch no-cap rt")
	devAgent, issueID := createClaimReclaimAgentAndIssue(t, ctx, rt, "Prior branch no-cap dev")
	nextAgent := dbfx.Agent(t, "Prior branch no-cap next", rt)

	const branch = "agent/agent/ework-149"
	priorTaskID := seedQueuedIssueTask(t, ctx, devAgent, rt, issueID)
	dbfx.Exec(t, `
		UPDATE agent_task_queue
		SET status = 'completed', branch_name = $2, completed_at = now()
		WHERE id = $1
	`, priorTaskID, branch)

	taskID := seedQueuedIssueTask(t, ctx, nextAgent, rt, issueID)

	resp := claimInstructionsForTask(t, rt, taskID, "")
	if strings.Contains(resp, branch) {
		t.Fatalf("claimed instructions carry a handoff pointer without the capability:\n%s", resp)
	}
}

// claimInstructionsForTask claims as a daemon advertising the given
// capabilities and returns the agent instructions of the claimed task. Claims
// are cheap here: each test owns its own runtime, so exactly one task is queued.
func claimInstructionsForTask(t *testing.T, runtimeID, taskID, capabilities string) string {
	t.Helper()

	w := postBatchClaimWithCapabilities(t, testWorkspaceID, []string{runtimeID}, 5, capabilities)
	if w.Code != http.StatusOK {
		t.Fatalf("claim: expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var receipt struct {
		Tasks []struct {
			ID    string `json:"id"`
			Agent *struct {
				Instructions string `json:"instructions"`
			} `json:"agent"`
		} `json:"tasks"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &receipt); err != nil {
		t.Fatalf("decode claim receipt: %v", err)
	}
	for _, task := range receipt.Tasks {
		if task.ID != taskID {
			continue
		}
		if task.Agent == nil {
			t.Fatalf("claimed task %s has no agent payload", taskID)
		}
		return task.Agent.Instructions
	}
	t.Fatalf("task %s was not claimed; receipt = %s", taskID, w.Body.String())
	return ""
}
