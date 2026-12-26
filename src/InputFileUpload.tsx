import type {ParsedLabelsTyped} from './LabelParser';
import type {SxProps} from '@mui/system';

import InsertDriveFileRoundedIcon from '@mui/icons-material/InsertDriveFileRounded';
import {styled} from '@mui/joy';
import Box from '@mui/joy/Box';
import Button from '@mui/joy/Button';
import Card from '@mui/joy/Card';
import Divider from '@mui/joy/Divider';
import FormControl from '@mui/joy/FormControl';
import FormHelperText from '@mui/joy/FormHelperText';
import FormLabel from '@mui/joy/FormLabel';
import Input from '@mui/joy/Input';
import Stack from '@mui/joy/Stack';
import SvgIcon from '@mui/joy/SvgIcon';
import Typography from '@mui/joy/Typography';
import {useRef, useState} from 'react';

import FileUpload from './FileUpload';
import {getParsedLabelsFromFile} from './LabelParser';

const VisuallyHiddenInput = styled('input')`
  clip: rect(0 0 0 0);
  clip-path: inset(50%);
  height: 1px;
  overflow: hidden;
  position: absolute;
  bottom: 0;
  left: 0;
  white-space: nowrap;
  width: 1px;
`;

type Props = {
  cardStyle: SxProps;
  children?: React.ReactNode;
  labelCount: number | null;
  onLabelPrefixChange: (prefix: string) => void;
  /** Null when there is no file, or none that can be read */
  onNewLabelData: (labels: ParsedLabelsTyped | null) => void;
};

export default function InputFileUpload({
  children,
  onNewLabelData,
  onLabelPrefixChange,
  labelCount,
  cardStyle,
}: Props) {
  const [file, setFile] = useState<File | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [labelData, setLabelData] = useState<ParsedLabelsTyped | null>(null);
  const [labelPrefix, setLabelPrefix] = useState<string>('');
  const [fileError, setFileError] = useState<string | null>(null);

  // Reading a large file can take longer than choosing another one
  const chosenFileRef = useRef<File | null>(null);

  // The labels of the file before must not stay ready to sync
  const removeFile = () => {
    chosenFileRef.current = null;
    setFile(null);
    setFileError(null);
    setLabelData(null);
    onNewLabelData(null);
    setUploadProgress(0);
  };

  return (
    <Card sx={cardStyle}>
      <Box sx={{mb: 1}}>
        <Typography level="title-md">Step 3: Upload Labels</Typography>
        <Typography level="body-sm">
          Upload a .csv/.json file containing the labels to apply to your YNAB
          transactions.
        </Typography>
      </Box>
      <Divider />
      <Stack alignItems="start" spacing={2} sx={{my: 1}}>
        <Button
          color="neutral"
          component="label"
          onClick={removeFile}
          role={undefined}
          startDecorator={
            <SvgIcon>
              <svg
                fill="none"
                stroke="currentColor"
                strokeWidth={1.5}
                viewBox="0 0 24 24"
                xmlns="http://www.w3.org/2000/svg">
                <path
                  d="M12 16.5V9.75m0 0l3 3m-3-3l-3 3M6.75 19.5a4.5 4.5 0 01-1.41-8.775 5.25 5.25 0 0110.233-2.33 3 3 0 013.758 3.848A3.752 3.752 0 0118 19.5H6.75z"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </SvgIcon>
          }
          sx={{width: 'fit-content'}}
          tabIndex={-1}
          variant="outlined">
          Upload csv/json file
          <VisuallyHiddenInput
            accept=".csv,application/json"
            onChange={(e) => {
              console.log('File uploaded', e);
              console.log(e.target.files?.[0]);
              const f = e.target.files?.[0];
              if (f == null) {
                console.error(
                  'No file uploaded even though onChange was called',
                );
                return;
              }

              removeFile();
              chosenFileRef.current = f;
              setFile(f);
              setUploadProgress(80);

              const reader = new FileReader();

              // TODO: set some kind of timeout timer in case load doesn't get called in time or never gets called
              reader.addEventListener(
                'load',
                () => {
                  if (chosenFileRef.current !== f) {
                    return;
                  }
                  // this will then display a text file
                  const fileText = reader.result;

                  if (typeof fileText !== 'string') {
                    throw new Error(
                      'FileReader().readAsText() did not return a string',
                    );
                  }

                  try {
                    const newParsedLabels = getParsedLabelsFromFile(fileText);
                    setLabelData(newParsedLabels);
                    onNewLabelData(newParsedLabels);
                    setUploadProgress(100);
                  } catch (error: unknown) {
                    console.error('The file could not be read', error);
                    setFileError(
                      error instanceof Error ? error.message : String(error),
                    );
                  }
                },
                false,
              );

              reader.addEventListener('error', () => {
                if (chosenFileRef.current === f) {
                  console.error('The file could not be read', reader.error);
                  setFileError(
                    'The browser could not read it. Is it still there?',
                  );
                }
              });

              reader.readAsText(f);

              // We want the user to be able to reupload the same file. If we don't do this then onChange is never called if they upload the same file.
              e.target.value = '';
            }}
            type="file"
          />
        </Button>

        {file != null && (
          <FileUpload
            duplicateRowsRemoved={labelData?.stats.duplicateRowsRemoved ?? null}
            fileName={file.name}
            fileSize={`${Math.round(file.size / 1000)}kb`}
            icon={<InsertDriveFileRoundedIcon />}
            importRowsCount={labelData?.stats.rowsParsed ?? null}
            importType={labelData?._type ?? null}
            labelCount={labelCount}
            onRemove={removeFile}
            progress={uploadProgress}
            sx={{maxWidth: '35em'}}
          />
        )}

        {(labelData?.stats.refusedOrders ?? []).length > 0 && (
          <Typography color="warning" level="body-sm" role="status">
            {`${labelData?.stats.refusedOrders?.length} of ${labelData?.stats
              .rowsParsed} orders could not be read and get no label. ${labelData?.stats.refusedOrders
              ?.slice(0, 5)
              .join('; ')}`}
          </Typography>
        )}

        {fileError != null && (
          <Typography color="danger" level="body-sm" role="alert">
            {`No labels were loaded from this file. ${fileError}`}
          </Typography>
        )}

        <Box>
          <FormControl sx={{maxWidth: '25em'}}>
            <FormLabel>Label Prefix</FormLabel>
            <Input
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                setLabelPrefix(e.target.value);
                onLabelPrefixChange(e.target.value);
              }}
              placeholder="Prefix"
              value={labelPrefix}
            />
            <FormHelperText>
              Add a prefix to help distinguish transactions from different
              sources (ie multiple people's Amazon accounts)
            </FormHelperText>
          </FormControl>
        </Box>

        {children != null && <Box>{children}</Box>}
      </Stack>
    </Card>
  );
}
