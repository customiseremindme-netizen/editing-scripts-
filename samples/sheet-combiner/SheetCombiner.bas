Attribute VB_Name = "SheetCombiner"
Option Explicit

' Sheet Combiner for Microsoft Excel
' Copies the rows of every workbook in a folder into one new sheet, matching columns by heading.
' In Excel: Alt+F11, File > Import File, choose this file, then Alt+F8 and run CombineFolder.

Public Sub CombineFolder()
    Dim folderPath As String, fileName As String
    Dim target As Worksheet, wb As Workbook, src As Worksheet
    Dim heads As Object, nextRow As Long, files As Long, rows As Long
    Dim allSheets As Boolean, problems As String
    Dim oldCalc As XlCalculation

    With Application.FileDialog(msoFileDialogFolderPicker)
        .Title = "Folder with the workbooks to combine"
        If .Show <> -1 Then Exit Sub
        folderPath = .SelectedItems(1) & Application.PathSeparator
    End With
    allSheets = (MsgBox("Combine every sheet in each workbook?" & vbNewLine & "Choose No to use only the first sheet.", vbYesNo + vbQuestion, "Sheet Combiner") = vbYes)

    Set target = Workbooks.Add(xlWBATWorksheet).Worksheets(1)
    target.Name = "Combined"
    Set heads = CreateObject("Scripting.Dictionary")
    heads.CompareMode = vbTextCompare
    target.Cells(1, 1).Value = "Source file"
    target.Cells(1, 2).Value = "Source sheet"
    heads("Source file") = 1
    heads("Source sheet") = 2
    nextRow = 2

    oldCalc = Application.Calculation
    Application.ScreenUpdating = False
    Application.EnableEvents = False
    Application.Calculation = xlCalculationManual
    On Error GoTo CleanUp

    fileName = Dir(folderPath & "*.xls*")
    Do While Len(fileName) > 0
        If Left$(fileName, 2) <> "~$" Then
            Set wb = Nothing
            On Error Resume Next
            Set wb = Workbooks.Open(folderPath & fileName, UpdateLinks:=0, ReadOnly:=True)
            On Error GoTo CleanUp
            If wb Is Nothing Then
                problems = problems & vbNewLine & fileName
            Else
                For Each src In wb.Worksheets
                    rows = rows + AppendSheet(src, target, heads, nextRow, fileName)
                    If Not allSheets Then Exit For
                Next src
                wb.Close SaveChanges:=False
                files = files + 1
            End If
        End If
        fileName = Dir()
    Loop

    target.Rows(1).Font.Bold = True
    target.Columns.AutoFit
    target.Range("A1").AutoFilter

CleanUp:
    Application.Calculation = oldCalc
    Application.EnableEvents = True
    Application.ScreenUpdating = True
    If Err.Number <> 0 Then
        MsgBox "Stopped: " & Err.Description, vbExclamation, "Sheet Combiner"
    Else
        MsgBox rows & " rows combined from " & files & " workbooks." & IIf(Len(problems) > 0, vbNewLine & vbNewLine & "Could not open:" & problems, ""), vbInformation, "Sheet Combiner"
    End If
End Sub

Private Function AppendSheet(src As Worksheet, target As Worksheet, heads As Object, ByRef nextRow As Long, fileName As String) As Long
    Dim used As Range, data As Variant, r As Long, c As Long, h As String, col() As Long, filled As Boolean
    Set used = src.UsedRange
    If used.Rows.Count < 2 Then Exit Function
    data = used.Value
    If Not IsArray(data) Then Exit Function

    ReDim col(1 To UBound(data, 2))
    For c = 1 To UBound(data, 2)
        h = ""
        If Not IsError(data(1, c)) Then h = Trim$(CStr(data(1, c)))
        If Len(h) > 0 Then
            If Not heads.Exists(h) Then
                heads(h) = heads.Count + 1
                target.Cells(1, heads(h)).Value = h
            End If
            col(c) = heads(h)
        End If
    Next c

    For r = 2 To UBound(data, 1)
        filled = False
        For c = 1 To UBound(data, 2)
            If col(c) > 0 Then
                If Not IsEmpty(data(r, c)) Then
                    target.Cells(nextRow, col(c)).Value = data(r, c)
                    filled = True
                End If
            End If
        Next c
        If filled Then
            target.Cells(nextRow, 1).Value = fileName
            target.Cells(nextRow, 2).Value = src.Name
            nextRow = nextRow + 1
            AppendSheet = AppendSheet + 1
        End If
    Next r
End Function
