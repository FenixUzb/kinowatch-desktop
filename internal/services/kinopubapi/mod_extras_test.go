package kinopubapi

import (
	"encoding/json"
	"testing"
)

func TestVoteResultUnmarshalFlexible(t *testing.T) {
	cases := []struct {
		name      string
		raw       string
		wantStat  int
		wantVoted bool
		wantTotal int
	}{
		{
			name:      "string total and numeric voted",
			raw:       `{"status":200,"voted":1,"total":"148"}`,
			wantStat:  200,
			wantVoted: true,
			wantTotal: 148,
		},
		{
			name:      "int total and bool voted",
			raw:       `{"status":"200","voted":true,"total":95}`,
			wantStat:  200,
			wantVoted: true,
			wantTotal: 95,
		},
		{
			name:      "false voted and float total",
			raw:       `{"status":200,"voted":false,"total":"0"}`,
			wantStat:  200,
			wantVoted: false,
			wantTotal: 0,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var got VoteResult
			if err := json.Unmarshal([]byte(tc.raw), &got); err != nil {
				t.Fatalf("Unmarshal(%s) failed: %v", tc.raw, err)
			}
			if got.Status != tc.wantStat || got.Voted != tc.wantVoted || got.Total != tc.wantTotal {
				t.Fatalf("got %+v, want status=%d voted=%v total=%d", got, tc.wantStat, tc.wantVoted, tc.wantTotal)
			}
		})
	}
}
