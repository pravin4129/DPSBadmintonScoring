import sys
import io
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
try:
    import PyPDF2
    with open(sys.argv[1], 'rb') as f:
        reader = PyPDF2.PdfReader(f)
        text = ""
        for page in reader.pages:
            text += page.extract_text()
        print(text)
except ImportError:
    print("PyPDF2 not installed. Please install it with: pip install PyPDF2")
    sys.exit(1)
except Exception as e:
    print(f"Error: {e}")
    sys.exit(1)
