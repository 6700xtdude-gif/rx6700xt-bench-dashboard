param(
    [int]$Count = 0,
    [int]$IntervalMs = 250
)

$code = @'
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;

public class AdlReader {
    public delegate IntPtr ADL_MAIN_MALLOC_CALLBACK(int size);
    private static IntPtr Malloc(int size) { return Marshal.AllocHGlobal(size); }
    private static ADL_MAIN_MALLOC_CALLBACK _cb = new ADL_MAIN_MALLOC_CALLBACK(Malloc);

    [DllImport("atiadlxx.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern int ADL2_Main_Control_Create(ADL_MAIN_MALLOC_CALLBACK cb, int enumConnected, out IntPtr ctx);

    [DllImport("atiadlxx.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern int ADL2_Main_Control_Destroy(IntPtr ctx);

    [StructLayout(LayoutKind.Sequential)]
    public struct ADLSingleSensorData {
        public int supported;
        public int value;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct ADLPMLogDataOutput {
        public int size;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 256)]
        public ADLSingleSensorData[] sensors;
    }

    [DllImport("atiadlxx.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern int ADL2_New_QueryPMLogData_Get(IntPtr ctx, int adapterIndex, ref ADLPMLogDataOutput output);

    private IntPtr _ctx = IntPtr.Zero;

    public bool Init() {
        return ADL2_Main_Control_Create(_cb, 1, out _ctx) == 0 && _ctx != IntPtr.Zero;
    }

    public int[] Read() {
        if (_ctx == IntPtr.Zero) return null;
        ADLPMLogDataOutput pm = new ADLPMLogDataOutput();
        pm.size = Marshal.SizeOf(typeof(ADLPMLogDataOutput));
        pm.sensors = new ADLSingleSensorData[256];
        if (ADL2_New_QueryPMLogData_Get(_ctx, 0, ref pm) != 0) return null;
        // [0]=gfxClk, [1]=memClk, [2]=edgeTemp, [3]=fanRpm, [4]=fanPct, [5]=gfxUtil, [6]=memUtil, [7]=gfxPower, [8]=hotspotTemp, [9]=boardPower
        int[] res = new int[10];
        res[0] = pm.sensors[1].supported != 0 ? pm.sensors[1].value : -1;
        res[1] = pm.sensors[2].supported != 0 ? pm.sensors[2].value : -1;
        res[2] = pm.sensors[8].supported != 0 ? pm.sensors[8].value : -1;
        res[3] = pm.sensors[14].supported != 0 ? pm.sensors[14].value : -1;
        res[4] = pm.sensors[15].supported != 0 ? pm.sensors[15].value : -1;
        res[5] = pm.sensors[19].supported != 0 ? pm.sensors[19].value : -1;
        res[6] = pm.sensors[20].supported != 0 ? pm.sensors[20].value : -1;
        res[7] = pm.sensors[23].supported != 0 ? pm.sensors[23].value : -1;
        res[8] = pm.sensors[27].supported != 0 ? pm.sensors[27].value : -1;
        res[9] = pm.sensors[41].supported != 0 ? pm.sensors[41].value : -1;
        return res;
    }

    public void Close() {
        if (_ctx != IntPtr.Zero) {
            ADL2_Main_Control_Destroy(_ctx);
            _ctx = IntPtr.Zero;
        }
    }
}

public class WddmReader : IDisposable {
    private PerformanceCounter _dedCounter;
    private PerformanceCounter _shrCounter;
    private PerformanceCounter _diskReadCounter;
    private PerformanceCounter _diskWriteCounter;
    private PerformanceCounterCategory _procCat;
    private static readonly Regex _pidRegex = new Regex(@"pid_(\d+)", RegexOptions.Compiled | RegexOptions.IgnoreCase);

    public bool Init() {
        try {
            var cat = new PerformanceCounterCategory("GPU Adapter Memory");
            string bestInst = null;
            float bestVal = -1f;
            foreach (string inst in cat.GetInstanceNames()) {
                if (inst.IndexOf("phys_0", StringComparison.OrdinalIgnoreCase) < 0) continue;
                try {
                    using (var c = new PerformanceCounter("GPU Adapter Memory", "Dedicated Usage", inst, true)) {
                        float v = c.NextValue();
                        if (bestInst == null || v > bestVal) {
                            bestVal = v;
                            bestInst = inst;
                        }
                    }
                } catch {}
            }
            if (bestInst != null) {
                _dedCounter = new PerformanceCounter("GPU Adapter Memory", "Dedicated Usage", bestInst, true);
                _shrCounter = new PerformanceCounter("GPU Adapter Memory", "Shared Usage", bestInst, true);
                _dedCounter.NextValue();
                _shrCounter.NextValue();
            }
            try {
                _diskReadCounter = new PerformanceCounter("PhysicalDisk", "Disk Read Bytes/sec", "_Total", true);
                _diskWriteCounter = new PerformanceCounter("PhysicalDisk", "Disk Write Bytes/sec", "_Total", true);
                _diskReadCounter.NextValue();
                _diskWriteCounter.NextValue();
            } catch {}
            _procCat = new PerformanceCounterCategory("GPU Process Memory");
            return _dedCounter != null;
        } catch {
            return false;
        }
    }

    public int[] ReadVramMB() {
        int dedMB = 0;
        int shrMB = 0;
        try {
            if (_dedCounter != null) dedMB = (int)Math.Round(_dedCounter.NextValue() / 1048576.0);
            if (_shrCounter != null) shrMB = (int)Math.Round(_shrCounter.NextValue() / 1048576.0);
        } catch {}
        return new int[] { dedMB, shrMB };
    }

    public double[] ReadDiskMBs() {
        double readMBs = 0.0;
        double writeMBs = 0.0;
        try {
            if (_diskReadCounter != null) readMBs = Math.Round(_diskReadCounter.NextValue() / 1048576.0, 1);
            if (_diskWriteCounter != null) writeMBs = Math.Round(_diskWriteCounter.NextValue() / 1048576.0, 1);
        } catch {}
        return new double[] { readMBs, writeMBs };
    }

    public Dictionary<int, int> ReadProcessVram() {
        var map = new Dictionary<int, int>();
        try {
            if (_procCat == null) _procCat = new PerformanceCounterCategory("GPU Process Memory");
            InstanceDataCollectionCollection data = _procCat.ReadCategory();
            if (data == null || !data.Contains("Dedicated Usage")) return map;
            InstanceDataCollection dedCol = data["Dedicated Usage"];
            foreach (DictionaryEntry entry in dedCol) {
                var instData = entry.Value as InstanceData;
                if (instData == null) continue;
                long raw = instData.RawValue;
                if (raw <= 1048576L) continue;
                Match m = _pidRegex.Match(instData.InstanceName);
                if (!m.Success) continue;
                int pid;
                if (!int.TryParse(m.Groups[1].Value, out pid)) continue;
                int mb = (int)Math.Round(raw / 1048576.0);
                int cur;
                map[pid] = map.TryGetValue(pid, out cur) ? (cur + mb) : mb;
            }
        } catch {}
        return map;
    }

    public void Dispose() {
        if (_dedCounter != null) { _dedCounter.Dispose(); _dedCounter = null; }
        if (_shrCounter != null) { _shrCounter.Dispose(); _shrCounter = null; }
        if (_diskReadCounter != null) { _diskReadCounter.Dispose(); _diskReadCounter = null; }
        if (_diskWriteCounter != null) { _diskWriteCounter.Dispose(); _diskWriteCounter = null; }
    }
}
'@

Add-Type -TypeDefinition $code
$adl = New-Object AdlReader
$adlOk = $adl.Init()
$wddm = New-Object WddmReader
$null = $wddm.Init()

$procList = @()
$i = 0
try {
    while ($Count -eq 0 -or $i -lt $Count) {
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        $i++

        $vramPair = $wddm.ReadVramMB()
        $vramMB = $vramPair[0]
        $sharedMB = $vramPair[1]
        $diskPair = $wddm.ReadDiskMBs()
        $diskReadMBs = $diskPair[0]
        $diskWriteMBs = $diskPair[1]

        if (($i - 1) % 8 -eq 0) {
            $pidVram = $wddm.ReadProcessVram()
            $nextProcs = @()
            try {
                $allProcs = Get-Process -ErrorAction SilentlyContinue
                $byId = @{}
                foreach ($p in $allProcs) {
                    $byId[$p.Id] = $p
                }

                $seenIds = @{}
                foreach ($p in $allProcs) {
                    if ($p.ProcessName -match '^(llama|llama-server|llama-bench|v41_serve2_BF|strata|dwm)') {
                        $seenIds[$p.Id] = $true
                        $vMb = if ($pidVram.ContainsKey($p.Id)) { $pidVram[$p.Id] } else { 0 }
                        $nextProcs += [pscustomobject]@{
                            pid = $p.Id
                            name = $p.ProcessName
                            vramMB = $vMb
                            hostMB = [math]::Round($p.WorkingSet64 / 1MB)
                        }
                    }
                }

                foreach ($kv in $pidVram.GetEnumerator()) {
                    if (-not $seenIds.ContainsKey($kv.Key) -and $byId.ContainsKey($kv.Key)) {
                        $p = $byId[$kv.Key]
                        $nextProcs += [pscustomobject]@{
                            pid = $p.Id
                            name = $p.ProcessName
                            vramMB = $kv.Value
                            hostMB = [math]::Round($p.WorkingSet64 / 1MB)
                        }
                    }
                }

                $procList = @($nextProcs | Sort-Object -Property @{Expression = 'vramMB'; Descending = $true}, @{Expression = 'hostMB'; Descending = $true} | Select-Object -First 6)
            } catch {}
        }

        $s = if ($adlOk) { $adl.Read() } else { $null }
        $obj = [ordered]@{
            vramMB = $vramMB
            sharedMB = $sharedMB
            diskReadMBs = $diskReadMBs
            diskWriteMBs = $diskWriteMBs
            gfxClk = if ($s) { $s[0] } else { -1 }
            memClk = if ($s) { $s[1] } else { -1 }
            gpuTemp = if ($s) { $s[2] } else { -1 }
            fanRpm = if ($s) { $s[3] } else { -1 }
            fanPct = if ($s) { $s[4] } else { -1 }
            gpuUtil = if ($s) { $s[5] } else { -1 }
            memUtil = if ($s) { $s[6] } else { -1 }
            gfxPower = if ($s) { $s[7] } else { -1 }
            hotspotTemp = if ($s) { $s[8] } else { -1 }
            boardPower = if ($s) { $s[9] } else { -1 }
            processes = $procList
        }
        [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 4))
        [Console]::Out.Flush()
        if ($Count -eq 0 -or $i -lt $Count) {
            $sleepMs = [Math]::Max(20, $IntervalMs - [int]$sw.ElapsedMilliseconds)
            Start-Sleep -Milliseconds $sleepMs
        }
    }
} finally {
    $wddm.Dispose()
    $adl.Close()
}
